# M2a catalog: design

Stock and batches (2.7, 2.8, 3.1 to 3.9) are superseded on 23 November 2026 by
`2026-11-23-scheduler-rethink-design.md` and ADR 0021. The rest of this design stands.

Status: designed with the owner on 2026-10-31, revised on 2026-11-02 for prints that serve
several orders (decision 13, 3.8), and revised on 2026-11-04 after the owner reviewed the screens
(decisions 14 to 20, `docs/design/m2a/README.md`). Nothing here is built yet. It is the first third of
milestone M2 ({11.3} of the main design, `2026-10-25-farm-manager-design.md`), which is split into M2a
catalog, M2b files and printing, and M2c queues and their consequences. Backlog item {12.4ar} points here.

M2a covers parts, products, plates, orders with batches, margins and stock, the colours and filament
mappings these need, the spool picker, and the input M3 reads from them. It does not upload or analyse
gcode, so it does not create plates or plate versions either (M2b), and it does not clear plates, record
rejects, repeat prints or recover after a restart (M2c). Section 9 lists what those two must know.
Section 12 lists the screens.

There are no prices. The main design keeps finished-goods inventory, assembly, shipping and invoicing
out ({2.2.2}); "margin" here means the spare parts a batch plans for rejects ({3.7}).

Values the owner did not rule on are marked **[default]** and listed in section 11.

Where this document and the main design disagree, this document wins. It replaces the per-product
counter of complete kits in {3.10} and {4.11.2} (decision 10) and adds colour to everything {3.8} to
{3.10} say about plates, orders and stock.

## 1. The owner's decisions

1. A plate is gcode sliced for one printer profile and one or more filament profiles of the slicer, one
   per filament slot in the file. Colour comes last: the farm starts from the profiles the file was
   sliced for and then looks at which loaded filaments suit them.
2. The manager keeps a compatibility map between the slicer's filament profiles and Spoolman filaments.
   The map is allowed to be out of date. Wherever a person picks a spool, the list also offers unknown
   and incompatible spools, and picking one asks whether to save that compatibility or to use the spool
   this once.
3. A file may use several filaments: several tools, a multi-material unit that feeds one tool from
   several spools, or a manual filament change at a pause. All three look the same to the catalog: a
   list of slots.
4. An order may set, for each colour of a part, which colours are allowed (any number of values) and
   whether mixing is allowed. With mixing, a print may start on one allowed colour and continue on
   another when the spool runs out. Without it, the print needs enough filament of one allowed colour on
   the spool, or a replacement of that same colour within reach.
5. A part printed in several colours by design has named colours of the part ("body", "ears"). A plate
   version maps its filament slots to them, and an order sets one colour rule per colour of a part, each
   with its own mixing flag. A part with one colour shows no colour block in the UI. The UI calls these
   "colours of a part" and never says "role"; the data model and the code call them roles (2.1).
6. Parts whose colour mixed during a print go to stock as mixed, with the set of filaments used, and only
   orders that allow mixing and accept all of those filaments take them.
7. A colour rule has required materials (decision 15) and one of four modes: any filament; named
   colours of the farm (the default in the picker); close to a hex value within a threshold; exact
   Spoolman filaments. Stock records the actual filament of each role, and the mode is only a filter
   applied when stock is matched to an order.
8. A margin on a BOM line is either a percentage or a fixed number of parts per batch, chosen per line.
   An order can override it per part. An order for loose parts sets its margin on the order.
9. When a batch has enough good parts it stops asking for prints, but a person closes it. On closing,
   that person decides whether the parts beyond the required quantity go into the box or back to stock.
10. One order is one product or one part ({3.9}). Several things for the same customer are several
    orders. An order holds one quantity; it is never split by colour. Ten black and ten pink laser
    mice are two orders.
11. An order has one deadline, as `SchedulerOrder.deadline` has. An early first box is a separate order.
12. There is no stock of complete kits. "There are 10 spare cat wands" adds 10 handles, 10 feather clips
    A and 10 feather clips B to part stock.
13. One print may deliver parts to batches of several orders: people print in kits, a cat wand handle
    and a scratching post base on one bed (2 November 2026, main design {4.3.18}). A run carries an
    allocation of its parts to batches (3.8).

Decisions 14 to 20 came from the owner's review of the screens on 2026-11-04
(`docs/design/m2a/README.md`):

14. A filament profile belongs to one printer profile. Its key is its name and the printer profile: a
    slicer preset cut for one printer does not suit another (2.4).
15. Material matters more than colour. Every colour rule says which materials it accepts: one or
    more ("PLA" and "PLA Matte" may both suit), or "Any material" chosen on purpose, because sometimes
    the material really does not matter. Only plates sliced for one of those materials and only spools
    of them are used (2.6). The owner chose several materials over one on 2026-11-04.
16. Plates have no colour. A plate version's slots carry the slicer's filament profile and grams; the
    only link to colour is the map from slot to colour of a part (2.5).
17. M2a has no hand-made plates or versions. Plates and versions come from sliced files through M2b's
    list of files that need attention and its confirmation dialog. Until M2b, tests and the development
    seed create them (2.5).
18. Stock is an optional feature, switched in Farm settings > General > Features next to "Print
    blocks" (3.9).
19. The spool picker of decision 2 is built in M2a, with search and filters for 100 to 200 spools. It
    replaces the placeholder list of the M3 spool card's "Change filament" and "Spool replaced"
    (2.9).
20. The farm's one Spoolman is set on a tab "External services" of Farm settings (section 12).
    Spoolman behind HTTP Basic authentication is required (owner, 4 November 2026): the tab takes an
    optional login and password. The password is kept as a farm secret, never sent back by the API,
    never written to logs, events or error texts; an empty password field keeps the stored one and
    clearing it is its own action. A new address or login drops the stored password unless a new
    one comes in the same change, so the password never goes to a host it was not given for. A login or password inside the address is refused with a pointer to
    the login fields. The server sends `Authorization: Basic` on every request; a 401 or 403 from
    Spoolman is its own state on the tab, "Spoolman refused the login or password", not "unavailable".
    When a login is set and the address is plain `http://` outside a private network, the tab warns
    that the password travels as plain text; saving is still allowed. The server calls any address the
    farm's admin sets, inside a private network or not; it follows no redirects, waits 3 s and reads at
    most 4 MB per reply.

Backlog items that came up: an order group (12.4as), creating several orders at once with a date and a
quantity each (12.4at), and an integration with the Orca slicer's cloud (12.4au).

## 2. The model

The running example is the cat wand toy: one handle, one feather clip A and one feather clip B. The
farm has printers Luna, Mittens, Tiger and Socks.

### 2.1 Parts and their colours

The model the UI shows is product, then parts, then colours of a part.

A part is a printable piece: a name, an optional picture and an archived flag. The picture is stored
with the file storage layer (consumer `part`, role `picture`); M2b fills it from a plate thumbnail when
the part has none.

Every part has at least one colour, ordered. The UI says "colour of the part"; the data model, the API
and the code call it a role (`part_roles`, `roleId`), and the rest of this document does too. A part
created by hand gets one role with an empty name, which the UI never shows: its page has no colour block
and offers "Print in several colours" instead. Adding a second colour asks to name the first. The laser
mouse has two: "body" and "ears". A role in use by stock, an order or a plate version cannot be removed;
renaming is always allowed. **[default]**

### 2.2 Products and BOM lines

A product is a kit of parts: a name, an optional customer, BOM lines and an archived flag. A BOM line is
a part, a quantity per kit and a margin. A part appears once per product.

A margin is `{ kind: 'percent', value }` or `{ kind: 'count', value }`, or none. For a batch of N kits
and a line of quantity Q, the percentage gives `ceil(N × Q × value / 100)` extra parts and the count
gives `value` extra parts, whatever the batch size. A 10% margin on clip A in a batch of 100 wands plans
110 clips; in a batch of 3 wands it plans 4.

### 2.3 Customers

A customer is a name. Products and orders may carry one ({3.5}); a new order takes its product's
customer, and the person can change it. Queues get their customer in M2c. **[default]**

### 2.4 Named colours and the filament maps

A named colour is a farm-wide name such as "black", "pink" or "black with glitter", with an optional hex
value for display. Each Spoolman filament belongs to at most one named colour. A filament without a
named colour gets one the first time someone picks it for a colour-bound order, or stays unnamed if
the person declines.

A multi-colour filament (Spoolman's coextruded or longitudinal kind) can belong to a named colour too.
It matches by its whole combination of colours and its kind, never by one of its colours or by its
name (M3 screens, `docs/design/m3/README.md`, screen 8). So a named colour holds either single-colour
filaments or filaments of one combination and kind, never a mix. **[default]**

A named colour can be deleted once no active or paused order and no queue row with parts to make names
it. **[owner, 22 December]** Its filaments lose it, and finished orders still show its name as deleted.
The rest works as for effects (`2026-12-21-filament-effects-design.md`, "The list of effects").

A filament profile is a slicer's filament preset as it is named in the gcode, together with the
material the file states for it and the printer profile it belongs to (decision 14). Its key is the
name and the printer profile: "Cat PLA Basic" for one printer profile and "Cat PLA Basic" for another are
two profiles with their own links. The list of profiles filters by printer profile and material, and a
plate's slots use only profiles of the plate's printer profile. Each filament profile has a set of
compatible Spoolman filaments; a person links several at once, from a list filtered by search,
material (the profile's own at first), maker and colour. M2b creates filament profiles as it reads
files; a person can also add them by hand.

Both maps change in two places: on their own screens, and in the spool picker of decision 2, which
saves the new link, or saves nothing when the person chooses "this time only".

A manual filament (one entered on a printer without Spoolman, I18 of the M3 plan) has no Spoolman id.
It never appears in the maps and counts as an unknown filament everywhere below. **[default]**

The Filaments page has a third section, "Density": every Spoolman filament with its density in
Spoolman, the density its used-up spools give and how many spools that is, and a "Correct" button
that writes the history's density to Spoolman. The rules are in the main spec, 4.5.12. Under the
history, the filament's density on each printer that has one (main spec 4.5.12a).

### 2.5 Plates and plate versions

A plate is one sliced file with the parts it prints. It has a name, the printer profile it was sliced
for, the tags a printer must have, a hassle level, an archived flag and its versions. The hassle level
(scheduler spec 17.3) is calm, normal or hassle, normal for a new plate; a person with `catalog.manage`
sets it on the plate page, and it belongs to the plate, not to a version. The profile is required: a plate
without one never fits a printer, as the M3 contract says. It is set when the plate is created and can
be changed later, after a confirmation (below). Several plates may yield the same part. A plate has no
colour (decision 16).

A plate version is immutable once created. It holds:

- its number and when it was created;
- its yields: how many of each part one print gives (a "Wand handles x4" version yields 4 handles);
- its filament slots: the slot index as the file numbers it, the filament profile (one of the plate's
  printer profile), and the grams the slot uses;
- its role map: for every colour of every part it yields, the slot that prints it. This is the only
  link between a plate and colour; the UI calls it "which slot prints which colour of the part";
- the print time and first-layer bed temperature;
- its file, attached through the file storage layer by M2b with roles `original` and `marked`.

New work uses the newest version; queued and running work keeps the version it was created with
({4.11.4}). A re-sliced file may change the yields, which is why yields belong to the version.

M2a has no way to create a plate or a version, in the UI or the API (decision 17). They come from
sliced files: M2b lists every file that arrives under "Files that need attention" on the plates screen,
and its confirmation dialog links the file to a new plate or makes it the next version of a plate (M2b
2.4; frames `plate-inbox` and `upload-confirm` in `docs/design/m2a/`). Until M2b, tests and the
development seed create plates and versions through the repository. A version without a file, which
the seed may create and which M2b leaves behind when a person deletes an old version's file, is never
printable and never reaches M3. **[default]**

The plate page in M2a shows the plate's versions read-only: per version its yields, its slots with
filament profile and grams (never a colour), its print time and whether it has a file. A person can
rename the plate, change its tags, change its printer profile and archive it. A person who may start
prints starts one from the plate's page, and from a part's page through the plates that give the part
(M2b 5.1). When a part gained a colour after some versions were made, the page says which versions do
not map it and that the scheduler ignores them (plan R19).

Changing the printer profile of a plate asks for a confirmation first. The dialog says how many
versions the plate has and that their files were sliced for the old printer profile. On confirm, each
slot's filament profile moves to the profile of the same name under the new printer profile, which is
created when it does not exist, as M2b creates profiles when it reads files (2.4). A newly created
profile starts with no links. The plate's tags stay. The change is recorded the way other catalog edits
are; M2a adds no plate history for it. Versions otherwise stay as they were: they are immutable, and
only the profile their slots point to follows the plate. **[default]**

When a plate's slots and a part's roles are both single, the role map fills itself. When a plate has two
slots and the laser mouse has two roles, the person maps them once per version in M2b's confirmation
dialog; a new version copies the previous map when its slot count is the same. **[default]**

### 2.6 Orders

An order has a name, a queue, a priority within the queue (1 is highest), an optional deadline, an
optional customer, a target and a state. The target is a product with a number of kits or a part with
a number of parts, plus a batch size in the same unit. The quantity is one number for the whole order,
never split by colour (decision 10).

Per part of the target the order may hold:

- a margin override (for a part order, the only margin);
- one colour rule per role (per colour of the part, in the UI's words): its materials, a mode, the
  values, and the mixing flag.

A role with no rule accepts any material and any filament. The materials are required on every rule
(decision 15): one or more, or "Any material" chosen on purpose. In the form the material chips are a
multi-select, and "Any material" is a chip of its own that clears the others. The choices are the
materials the farm's filament profiles and Spoolman filaments name; the screens show PLA, PETG, ABS and
TPU. **[default]** A filament, a slot or a lot matches when its material is one of the rule's,
compared without regard to case. A rule with materials accepts only filaments of one of them, and only
plate versions whose slots for that role are sliced for one of them (the slot's filament profile states
the material). In the `filament` mode the materials are the chosen filaments' own and the rule stores
none.

The modes and their values:

| Mode | Values | Accepts |
|---|---|---|
| `any` | none | every filament of the materials |
| `named` | named colours | every filament of the materials mapped to one of them |
| `hex` | hex values | every filament of the materials whose Spoolman colour is within `colourMatchDeltaE` of one of them |
| `filament` | Spoolman filament ids | those filaments only |

A single-colour hex value never matches a multi-colour filament (2.4); an order reaches one through a
named colour or the `filament` mode. **[default]**

The order form shows one block per colour of each part. The first block has one button, "Copy to all
parts", which copies its whole rule (materials, mode, values and mixing) to every other block of the
order. It is shown whenever the order has more than one colour block, whether they come from one part
with several colours or from several parts.

While a person edits a rule, the form previews what it accepts: the matching Spoolman filaments of the
rule's materials with their colour swatches, and the spools of those filaments on hand with their
remaining weight. For a `hex` rule the preview follows `colourMatchDeltaE` as it changes, so the person
sees which blacks are still in and which drop out. Changing the materials changes the preview at once:
a named colour "black" with only PETG ticked lists only the PETG filaments of "black", and ticking PLA
as well adds the PLA ones.

Each value forms one group. Mixing decides whether a print may change group when a spool runs out:
with mixing off, a black print may move from one black filament to another black one but not to blue.

The order states are `active`, `paused`, `done` (every batch closed) and `cancelled`. A paused order
keeps its batches and stock but gives M3 no demand. **[default]**

The order settings level that M3 phase 0 added (`SettingScope` `order`) holds `deadlineWarningLeadH`,
`deadlineMarginPct` and `colourMatchDeltaE` for one order.

### 2.7 Batches

An order is cut into batches of its batch size; the last batch takes what is left. A batch has a number,
a quantity, a state and, per part, a required count and a margin. The required count is the quantity
times the BOM quantity (or the quantity itself for a part order).

States:

- `open`: it asks for prints;
- `complete`: every part has at least its required count of good parts, so it stops asking, margin or
  not ({4.3.14});
- `closed`: a person closed it and decided where the extra parts go.

A complete batch whose good count drops below the required count again (a reject marked later in M2c)
goes back to `open`. A closed batch never reopens.

### 2.8 Stock

Stock is a count of parts, one per part, filament of each of its roles and holder. The code calls such
a count a lot. A lot without a batch is free stock; a lot with one is reserved for that batch or
printed for it, which are the same thing for counting.

Changed on 2026-11-09 by the owner: there is one lot per part, filaments and holder, never one per
print. A print, "Add kits" or a hand entry adds its parts to the lot with the same part, filaments and
holder and makes one only when none exists; a batch taking free parts moves them from the free lot to
its own lot of the same filaments. Lots carry no production date and no link to the lot they came from:
the movement history already says which run printed what. Two lots differ by filament, not by colour
name, because a colour rule may ask for one filament or a hex value (2.6): black filament A and black
filament B are two lots. A missing role and an `unknown` one are the same, and mixed filament ids are
compared as a set. The migration that made this change merged the lots of each part, filaments and
holder into one, moving their movements onto it; a lot at 0 stays only because history refers to it
and is never shown.

The stock page shows each part with its free and held totals and one row per lot above 0: its colours,
its count and who holds it. Free lots come first, then lots of batches. "Set count" on a part, also one
with no stock, sets it to what a person counted (F198, replacing the total of F192). The first field is
the free parts, the ones lying loose; under it each batch that holds the part has a field for its box
("Batch 4 box, Cat wand toys"), and the total is shown, not asked. A part on hand in several colours gets the same split per colour, free first. Only the fields a
person changed are saved, each moving only its own lot, so counting the free parts leaves what batches
hold alone. A part with nothing on hand gets one free field and the named colour the person picks, else
an unknown colour. The movements remember the lot's count before and after and that it was a lot's count
(`counted_scope`). Open batches still take free parts after a count (3.3), so before saving the dialog asks
the server what they would take (`POST /api/stock/parts/{id}/count/preview`, nothing written) and says which
batch takes how many, for the person to put in its box, and how many stay free. The API still sets a whole part or some of its colours to a total, as F192 did, and
still corrects one lot by a delta.

The filament of a role is one of:

- one Spoolman filament id;
- several filament ids, when the colour mixed during the print (decision 6);
- a named colour, when a person entered stock by hand and knew only the colour; **[default]**
- unknown.

Every change to a lot is a movement with a reason (`printed`, `reserved`, `released`, `boxed`,
`corrected`, `cancelled`, `untracked`), the batch, the print run when there is one, the person when
there is one, and a note. Counters are sums of movements, so the history explains every number.
**[default]** `untracked` is the extras of a batch closed while stock is switched off (3.9). A
note on a change by hand is optional and lands in the history.

"Add kits" adds the parts of a product's BOM to free stock. The filament of those parts is unknown
unless the person picks one named colour for all of them, so by default only orders that accept any
colour take them.

A lot matches a colour rule as follows:

| Lot filament | `any` | `named` | `hex` | `filament` |
|---|---|---|---|---|
| one filament | its named colour is listed | its hex is close enough | it is listed |
| mixed filaments | only with mixing on | every one matches, and mixing is on | the same | the same |
| a named colour | it is listed | no | no |
| unknown | no | no | no |

The rule's materials come first: a lot whose filaments are known matches only when each of them is of
one of the rule's materials, or the rule says "Any material". A lot by named colour or of unknown
filament has no known material and is not refused for it. **[default]**

### 2.9 The spool picker

The spool picker is decision 2 made concrete (decision 19). It is one dialog, opened wherever a person
picks the spool that is on a printer: the spool card's "Change filament" and "Spool replaced" (M3 plan
Task 6.4, whose placeholder list it replaces), and in M2b loading, a start confirmation and a filament
change at a pause (9.1). It needs Spoolman; a farm without one keeps the manual form of the M3 plan
(I18), and a farm with one has no "by hand" choice.

- A context line names the next plate's filament profile and printer profile, when there is a next
  plate.
- Search (spool number, filament name, colour) and filters: material (the profile's own at first, for
  this opening only), maker, colour, and spool state All, New or Started. A spool is new when nothing
  was used from it. The default order is started spools first.
- Spools of filaments linked to the profile come first; every other spool follows, marked "not
  linked" or "other material". When the profile has no links at all, every spool is listed and says
  so.
- Picking a spool that is not linked asks "Use it this time only" (the default) or "Save the link",
  which needs `filaments.map`.
- A spool that sits on another printer is marked. Picking it asks to take it off that printer when the
  printer is idle, which leaves that printer without a known filament. It is refused while that printer
  prints from it.
- A farm with 100 to 200 spools is normal. The picker shows quick colour chips, counts in the group
  titles, "Found N of M spools" with a reset, groups bounded with "Show N more", and the other group
  folded. Search and filtering run on the server (section 6).
- "Spool replaced" opens the same picker; unused spools of the loaded filament come first.

For each spool the picker needs its filament (name, maker, material, colour or colours), whether that
filament is linked to the profile, the printer it sits on and whether that printer prints from it, its
remaining weight, and whether anything was used from it.

## 3. Rules

### 3.1 Demand and `remaining`

For an open batch B and a part P:

- need = required + margin;
- have = the parts in lots held by B;
- running = parts of P that prints in progress allocate to B (3.8, 9.1);
- remaining(B, P) = max(0, need − have − running).

A complete or closed batch has no remaining. The order's demand for P is the sum over its open batches.
M3's own reservations are not subtracted; the engine subtracts and gives back its own (I17).

### 3.2 Opening the next batch

An active order opens its first batch when it is created. It opens batch k+1 as soon as remaining of
every part of batch k is zero, running prints counted ({4.3.13}), while quantity is left. The rule
applies again to k+1, so several batches can be open when long prints cover them. There is no other
limit. **[default]**

### 3.3 Reserving stock

A batch takes free stock when it opens and whenever free stock that matches its rules appears later (a
correction, extras returned by another batch, a repeat). It takes no more than its need. When several
batches want the same lot, they take it by queue priority, then order priority, then the order's age.
When several free lots match a batch, it takes the one with the fewest parts first, so small leftovers
go before large piles. (Changed on 2026-11-09; before, older lots went first.)

### 3.4 Good parts landing

A print run delivers its good parts by its allocation (3.8): each line to its batch. When that batch is
complete or closed, the line's parts go to the next open batch of the same order that needs that part
and accepts the filament; when there is none, to free stock. **[default]** Parts the run allocated to no
batch land in free stock, and 3.3 hands them on. When a run delivers fewer good parts than it
allocated, the lines lose parts as 9.2 says for rejects.

### 3.5 Closing a batch

A person closes a complete batch. The closing dialog shows the parts beyond the required count per part
and offers "in the box" or "back to stock", with stock as the preselected choice. **[default]** The
required parts leave the system as `boxed`, from the batch's smallest lots first, so extras going back
to stock come from its largest. (Changed on 2026-11-09; before, the newest lots went back.)

A person may also close a batch that is still open, after a confirmation that says what is missing
("Still missing: 4 feather clips A and 7 feather clips B"). The missing parts are not printed for it.
**[default]** With stock switched off, closing asks nothing about extras (3.9).

### 3.6 Changing and cancelling an order

Priority, deadline, queue, customer, colour rules and margins can change at any time. A colour rule
change releases reserved lots that no longer match back to free stock. The quantity can change but
not below the quantity of the batches already closed. A higher quantity first grows the newest batch
that is not closed, up to the batch size, and the rest opens as further batches; a complete batch that
grows opens again. A new batch size applies to batches not opened yet. **[default]**

Cancelling returns every lot held by its open and complete batches to free stock. Running prints are
not stopped ({4.3.17}); their parts go to free stock when they land. **[default]**

### 3.7 Archiving and deleting

Parts, products, plates and customers that anything refers to (a BOM line, a plate version, an order, a
lot, a movement, a run) are archived, never deleted ({4.11.6}). Anything nothing refers to can be
deleted. Archived parts and products cannot be put in new orders; an archived plate gives M3 nothing.

### 3.8 Allocating a run's parts

When a run is created, every part the plate version yields is allocated to batches, count by count.
Orders take parts in a given preference order, and within an order its open batches take them oldest
first. A batch takes at most its remaining (3.1), and only parts whose filament its colour rules accept
for the spool the run starts with, from slots sliced for one of each rule's materials (2.6). A part
may split between batches and orders: of six A clips, two go to batch 2 of the cat wands and four to
batch 1 of another order. What no batch takes is allocated to none and lands in free stock.

The preference order comes from whoever starts the run:

- A start by the scheduler brings the orders and the parts each gets (scheduler design 9.5). The
  dispatch job turns them into batches when it creates the run (M2b design 11.1). Demand may have
  dropped since the decision, for example because stock covered it; parts an order no longer needs go
  to none. When the order that set the plate's rank gets nothing, the job stops and the scheduler
  decides again.
- A manual start proposes the allocation with orders in the order of 3.3, and a person may change the
  batch of each part or choose none (M2b design 5.2).

The allocation is fixed once the run exists. It is what `running` counts (3.1) and what landing
follows (3.4). **[default]**

### 3.9 When stock is switched off

Stock is an optional feature (decision 18): the farm setting `stockFeature` (section 4), shown as the
switch "Stock" in Farm settings > General > Features, next to the "Print blocks" switch of the M3
screens. A farm that does not keep spare parts turns it off. Off means:

- 3.3 does not run: no batch takes free stock, so orders print every part new.
- Batches still count their own printed parts as lots they hold; `have`, `remaining` and demand (3.1)
  work as before, and so does the input to M3, which needs no change.
- Parts that land with no batch to take them (3.4), and the lots a cancelled order gives back (3.6),
  go to free stock as before. Nothing takes them while stock is off.
- Closing a complete batch asks nothing. The required parts are `boxed`; the extras leave with the
  movement `untracked` and are not counted anywhere, neither in the box nor in stock. **[default]**
- Correcting stock, adding a lot and "Add kits" are refused. Reading stock still works through the API.
  **[default]**
- The UI shows no Stock menu item or page, no stock columns or sections on parts, products and the part
  page, no "Add kits", and no extras question when closing a batch.

Turning it off changes no rows. Free lots, including those added while it was off, and the movement
history stay, and count again when it is turned on: the next `settle` lets open batches take free stock
as 3.3 says. **[default]**

## 4. Settings

| Key | Levels | Default | Description |
|---|---|---|---|
| `colourMatchDeltaE` | farm, order | 5 | How far a filament's colour may be from a hex value in a `hex` colour rule, as CIEDE2000 difference. 1 is barely visible; 10 is a clearly different shade. **[default]** |
| `stockFeature` | farm | `on` | `off` hides stock everywhere and makes orders print every part new (3.9). **[default]** |

## 5. Permissions

| Permission | Allows | Built-in roles **[default]** |
|---|---|---|
| `catalog.manage` | parts, products, a plate's name, tags, printer profile and archiving, customers, named colours, filament profiles | admin |
| `filaments.map` | saving a filament profile link or a filament's named colour, also from the spool picker | admin, operator |
| `filaments.density` | writing the density a filament's used-up spools give to Spoolman (main spec 4.5.12) | admin |
| `orders.manage` | creating, changing, pausing and cancelling orders | admin |
| `batches.close` | closing a batch and choosing where extras go | admin, operator |
| `stock.adjust` | correcting stock by hand | admin, operator |

Reading the catalog, orders and stock needs no permission beyond signing in, like the rest of the farm.
**[default]**

## 6. Capabilities

The API names capabilities, not screens. Each one is a route in the public API and a function in core.

- List, create, rename, archive and delete parts; add, rename, reorder and remove roles.
- List, create, change, archive and delete products and their BOM lines.
- List, create and rename customers.
- List, create, rename and delete named colours; link a Spoolman filament to a named colour or unlink it.
- List filament profiles by printer profile, material and search, and create them; link one or several
  Spoolman filaments to a profile or unlink one.
- List Spoolman filaments with search and filters (material, maker, colour, not yet linked to a given
  profile), each with its named colour.
- List Spoolman filaments with their density in Spoolman and the density their used-up spools give;
  write that density to Spoolman where it is offered (main spec 4.5.12).
- Given a filament profile and a Spoolman filament, say whether they are linked, not linked, or unknown
  because the profile has no links at all.
- Preview a colour rule before saving it: the filaments it accepts and the spools of them on hand, for
  any mode, any materials and any `colourMatchDeltaE`.
- List spools for the spool picker (2.9), searched, filtered and counted on the server: for a filament
  profile, linked spools first; for each spool its filament, link state, printer and use.
- Put a spool on a printer, taking it off another idle printer when the person confirms; refused while
  that printer prints from it (2.9, with the M3 plan's filament change).
- List, rename, tag and archive plates, and change a plate's printer profile (2.5); read every
  version. Plates and versions are created by M2b (2.5); M2a's repository creates them for tests
  and the development seed only.
- Create, change, pause, resume and cancel orders; read an order with its batches, their counts and
  their remaining demand.
- Close a batch with the extras choice.
- Read stock per part, per lot and per filament; correct a lot or add one by hand, with a required
  note; add stock as kits of a product ("10 spare cat wands" adds the BOM quantities of each part), of
  unknown colour unless one named colour is given. The writes are refused while stock is off (3.9).
- Read the movements of a part, a lot, a batch or an order.
- Propose the allocation of a plate version's parts for a spool, by the preference order of 3.3 or one
  the caller gives (3.8).
- Record good parts from a print run against the batches of its allocation, and take them back (for
  M2c's rejects).
- Build M3's catalog input: printable plates and the demand of active orders (section 7).

Events on the event stream: `order_changed` with the order id, raised on creating, changing, pausing,
resuming or cancelling an order and on a batch opening, completing, reopening or closing; and
`stock_changed` with the part id. `order_changed` is the event M3's loop listens for.

## 7. The contract to M3

M3's plan lists in "What M3 needs from M2" the types M2 must produce. M2a produces the catalog side.
Colour and material make three of the types differ from the plan; Phase 7 of M3 is corrected to match.

| Item in the M3 plan | M2a provides |
|---|---|
| `SchedulerPlate.id`, `versionId`, `name` | the plate and its newest printable version |
| `SchedulerPlate.profileId` | the plate's printer profile, always set |
| `SchedulerPlate.requiredTags` | the plate's tags |
| `SchedulerPlate.hassle` | the plate's hassle level (scheduler spec 17.3), added on 12 November 2026 |
| `SchedulerPlate.material`, `colour` | replaced by `slots` and `roles`, below |
| `SchedulerPlate.durationS`, `filamentG`, `bedTempC` | stored on the version; M2b fills them from the file; `filamentG` is the sum of the slots |
| `SchedulerPlate.yields` | the version's yields |
| `SchedulerOrder.id`, `name`, `queueId`, `priority`, `deadline` | the order |
| `SchedulerOrder.remaining` | replaced by `demand`, below; computed as in 3.1 with running work counted |
| `SchedulerQueue` | not M2a; M2c (M2a creates the queue row with name and priority, see 9.2) |
| `RunningPrint`, `Dispatcher` | not M2a; M2b |
| event `order_changed` | raised as in section 6 |
| "open the next batch when the current one is covered" | 3.2 |

The changed and new types:

```ts
/** One filament slot of a plate version: a tool, a lane of a multi-material unit or a pause change. */
export interface PlateSlot {
  /** The slot index as the file numbers it, from 0. */
  slot: number;
  /** Spoolman filaments linked to the slot's filament profile; null when the profile has no links yet. */
  compatibleFilamentIds: string[] | null;
  /** The material of the slot's filament profile, as the file states it. */
  material: string;
  filamentG: number;
}

/** Which slot prints which colour role (in the UI, colour of the part) of a part the plate yields. */
export interface PlateRole {
  partId: string;
  roleId: string;
  slot: number;
}

export interface SchedulerPlate {
  // id, versionId, name, profileId, requiredTags, durationS, filamentG, bedTempC, yields as before
  slots: PlateSlot[];
  roles: PlateRole[];
}

/** What an order accepts for one colour role of a part. */
export interface RoleRule {
  roleId: string;
  /**
   * The materials the slot and the spool may have, compared without regard to case; never empty.
   * Null means "Any material", which a person chose on purpose (or the role has no rule).
   */
  materials: string[] | null;
  /** Groups of acceptable Spoolman filament ids, one per value the order named; null means any filament. */
  accepts: string[][] | null;
  /** True: a print may move to another group when a spool runs out. False: it stays in one group. */
  mixing: boolean;
}

/** Parts still to print for one part of an order. */
export interface PartDemand {
  partId: string;
  count: number;
  /** One rule per role of the part; a role without a rule from the order gets `accepts: null`. */
  roles: RoleRule[];
}

export interface SchedulerOrder {
  // id, name, queueId, priority, deadline as before
  demand: PartDemand[];
}

export interface Spool {
  // as before (it already has `material`), plus:
  /** The Spoolman filament of the spool; null for a manual filament. */
  filamentId: string | null;
}
```

The plan's `SpareSpool`, a spool on hand for a runout (plan R3), carries `material` as well as
`filamentId`.

M2a resolves every mode into filament ids before M3 sees it: named colours through the colour map, hex
values through Spoolman's filament colours and `colourMatchDeltaE`, filaments as they are. It leaves out
filaments of other materials when it knows the filament list. M3 never reads colour names or hex
values. M3 does compare materials, which it already knows for every spool (`Spool.material`), so the
rule's materials hold for a manual filament and while Spoolman's list is unknown.

"Any material" is `materials: null`. A rule with materials carries a non-empty list; an empty list is
refused wherever a rule is written. The same representation holds in the order's rules, the API and
the types below.

A spool suits a slot of a plate for a part's role when the slot's material and the spool's are each
one of the role's materials (or the role takes any material), and its filament is in the slot's
compatible set and in one of the role's groups. A plate whose slot for a role has a material outside
the order's rule serves that order nothing, whatever spool is loaded. When `compatibleFilamentIds`
is null, M3 treats the slot as needing a person: it may reserve such a plate only for a start that a
person confirms, where the spool picker of decision 2 runs. **[default]** Without mixing, a
predicted runout needs a replacement spool in the same group; with mixing, any group will do.

A plate may serve several orders (decision 13). The types above do not change for it: the engine
allocates a plate's parts across `SchedulerOrder.demand` (scheduler design 9.5), and a part goes to an
order only when the loaded spool suits that order's rule for every role of the part. The allocation
travels with the reservation to the dispatch job, which turns it into batches (3.8).

What Phase 7 of M3 changes in code: `model.ts` takes the types above; `candidates.ts` (`fits`,
`consume`, `surplus`, and the allocation of the engine plan for plates that serve several orders,
`docs/superpowers/plans/done/2026-11-02-multi-order-plates.md`) matches spools against slots and role rules
and counts demand per `PartDemand`, materials included;
the runout advice of Phase 6 reads `mixing`; the explanations gain "no loaded filament matches the
order's colours" and "filament profile has no compatible filaments yet".

## 8. Data

New tables, each with `describeTable` in its migration: `customers`, `parts`, `part_roles`, `products`,
`bom_lines`, `named_colours`, `colour_filaments`, `filament_profiles` (with the printer profile it
belongs to, decision 14), `filament_profile_filaments`, `plates`, `plate_versions`,
`plate_version_parts`, `plate_version_slots`, `plate_version_roles`, `queues` (name and priority only,
see 9.2), `orders`, `order_parts`, `order_colour_rules` (with the rule's materials, decision 15),
`batches`, `batch_parts`, `stock_lots`, `stock_movements`, and `external_services` for the farm's
Spoolman. Settings at the `order` level and `stockFeature` use the existing `setting_values` table.
`docs/schema.md` is regenerated with them.

## 9. What M2b and M2c must know

### 9.1 M2b, files and printing

- A plate version gets its file through `attach` with roles `original` and `marked`; its thumbnail with
  role `thumbnail`. Uploading a file creates a version; a byte-identical file costs nothing.
- Reading a file fills the version: print time, bed temperature, the filament slots with each slot's
  filament profile name, material and grams, the object names for the object-to-part map (from which
  the yields follow), and how each slot is fed when the file says so (tool, multi-material lane, pause
  change). It creates filament profiles it has not seen, keyed by name and the plate's printer
  profile (2.4).
- M2a has no UI or route that creates plates or versions (2.5). M2b's list of files that need
  attention and its confirmation dialog are the only way in; the screens drew them as `plate-inbox`
  and `upload-confirm` in `docs/design/m2a/`.
- The role map of 2.5 is part of confirming an upload, next to the object-to-part map. The dialog
  calls it "Which slot prints which colour of the part"; the version table never shows a colour.
- A print run records the plate version, its allocation (3.8) and its yields, so 3.1 can count running
  work. `RunningPrint` carries the allocation too.
- A run records the filament of every slot it printed with, and every spool change during the print,
  so the parts it delivers carry the right filament per role (one id, or several when mixed).
- M2a builds the spool picker (2.9). M2b opens it where spools are chosen: loading, a start
  confirmation and a filament change at a pause. It lists linked spools first and every other spool
  after them, marked "not linked" or "other material", and calls the link capabilities of section 6
  when the person saves.

### 9.2 M2c, queues and consequences

- M2a creates the `queues` table with a name and a priority, because an order needs a queue. M2c adds
  the printers that serve it, the parts order (`balanced_kits` or `part_by_part`), the customer and the
  location.
- Clearing records good parts through "record good parts from a run"; a reject marked at clearing or
  later takes parts back through the same capability, which may reopen a complete batch (2.7). When a
  run allocated one part to several batches, a reject takes the part from the batch whose order came
  last in the allocation, so the order that set the plate's rank keeps its parts. **[default]** A reject
  on a run whose batch is closed changes only stock: if the parts went to stock, the lot shrinks; if they
  went into the box, nothing changes. **[default]** A reject takes parts of the same part and filaments
  first from the lots the run's parts landed in, then from the free lot, then from lots of other batches
  that are not closed; never from the box, and no more than it finds. (Changed on 2026-11-09, when lots
  stopped keeping the lot they were split from.)
- Rejects go back into demand by themselves, because a lower `have` raises `remaining` (3.1), unless
  the margin covers them.
- Changed by M2c 6.1: a repeat allocates its parts like a manual start. The earlier rule: a repeat outside the queue ({4.2.10}) has no batch; its good parts go to free stock and from there to
  any batch that matches (3.3). **[default]**
- An adopted external print with no known plate delivers no parts when it ends. A person can map it
  later from the printer's history: pick the plate version, and optionally an allocation (proposed as
  in 3.8), and confirm the good parts; they land as in 3.4, or in free stock without a batch. A print recognised by
  its file delivers parts like any run, to free stock when no batch is known. **[default]**
- `exclude_object` counts excluded objects as rejects of the parts they map to.

## 10. Testing

- 3.1 to 3.4 and 3.8 are pure functions in core, tested with a fixed `Clock`: batch k+1 opening while
  prints run, a failed print reopening demand, stock taken by priority, extras landing after a batch
  closed, a "handle + post base" run counting as running work for a cat wand batch and a scratching
  post batch, six A clips split two and four between two orders, a part whose filament one order's rule
  refuses going to the next order, and a reject on a split run taken from the last order.
- The colour match table of 2.8 is tested row by row, including a mixed lot against an order without
  mixing, and the materials check before it.
- Resolving modes into filament ids is tested with a fake Spoolman filament list: a named colour with
  two filaments, a hex value near two of three blacks, a filament no longer in Spoolman, the named
  colour "black" with only PETG keeping only the PETG filament, "black" with PLA and PLA Matte keeping
  the filaments of both, materials compared without regard to case ("pla" matches "PLA"), and a
  multi-colour filament that no hex value matches.
- With stock off (3.9): a new order takes no free stock, closing a complete batch writes its extras as
  `untracked`, hand corrections are refused, and turning stock on lets open batches take free stock.
- The spool list for the picker is tested against 187 fake spools: counts, "found N of M", the bounded
  groups, the filters, and a spool on a printing printer that cannot be taken.
- The M3 input builder is tested against M3's own engine fixtures: a laser mouse order with grey or
  black bodies and pink ears, plates for Luna and Tiger, and spools that do and do not suit; a PETG
  plate serves no order whose rule takes only PLA, and does serve one that takes PLA and PETG.
- Changing a plate's printer profile moves every slot to the profile of the same name under the new
  printer profile, creates a missing one without links, keeps an existing one with its links, and
  keeps the plate's tags.

## 11. Values the owner did not rule on

Each of these is **[default]** and can be changed. The owner approved all of them on 2026-10-31, adding
the rule preview to `colourMatchDeltaE` and the later mapping of external prints. The rows on a run's
allocation and rejects on a split run came with decision 13; the owner approved them on 2026-11-02.
The last seven rows came with the screen review of 2026-11-04 and are not approved yet. The row on
changing a plate's printer profile is the owner's own default of 2026-11-04.

| Topic | Value |
|---|---|
| Roles (colours of a part) in use | cannot be removed; renaming is allowed (2.1) |
| Customers | a name; on products and orders, an order takes its product's customer (2.3) |
| Manual filaments | not in the maps; count as unknown filament (2.4) |
| Plate versions without a file | only from the seed or after M2b deletes an old version's file; never printable (2.5) |
| Changing a plate's printer profile | after a confirmation that names the versions; slots move to the profile of the same name under the new printer profile, created without links when missing; tags stay (2.5) |
| Role map | fills itself for one slot and one role; copied to a new version with the same slot count (2.5) |
| Order states | `active`, `paused`, `done`, `cancelled`; paused gives M3 no demand (2.6) |
| Stock by named colour | a hand entry may name a colour instead of a filament (2.8) |
| Stock history | movements with a reason; counters are sums (2.8) |
| Open batches | no limit beyond the covering rule (3.2) |
| Who takes free stock first | queue priority, then order priority, then order age; the smallest matching lot first (3.3) |
| Parts landing on a finished batch | next open batch of the order that accepts them, else free stock (3.4) |
| A run's allocation | fixed when the run is created; parts no batch takes go to none and land in free stock (3.8) |
| Rejects on a split run | taken from the batch whose order came last in the allocation (9.2) |
| Extras choice | preselected "back to stock"; extras leave from the batch's largest lots (3.5) |
| Closing an open batch | allowed after a confirmation (3.5) |
| Order changes | quantity not below closed batches; batch size applies to unopened batches; a colour change releases lots that no longer match (3.6) |
| Cancelling | lots return to free stock; running prints finish and go to stock (3.6) |
| `colourMatchDeltaE` | 5, farm and order levels, with a preview of what a rule accepts (2.6, section 4) |
| Permissions | five permissions and their built-in roles as in section 5; reading needs only a sign-in |
| Slots with no compatible filaments | only a start a person confirms (section 7) |
| Rejects on a closed batch | change stock only (9.2) |
| Repeats | parts go to free stock (9.2) |
| External prints | none without a plate until a person maps one from history; recognised ones like a run (9.2) |
| Multi-colour filaments | one named colour holds one combination and kind; a hex value never matches one (2.4, 2.6) |
| Material choices | the materials the farm's profiles and Spoolman filaments name; matching ignores case (2.6) |
| Material of hand lots | a lot by named colour or of unknown filament is not refused for its material (2.8) |
| Stock switch | `stockFeature` on by default (section 4) |
| Extras with stock off | leave as `untracked`, counted nowhere (3.9) |
| Stock writes with stock off | corrections, hand lots and kits refused; reads work (3.9) |
| Turning stock on again | free lots count again and the next `settle` hands them to open batches (3.9) |

## 12. Screens

The owner reviewed the screens on 2026-11-04. `docs/design/m2a/README.md` records the decisions and
lists every frame by id, with an English and a Ukrainian string for every text in `strings.tsv`. The
build follows the frames. Where a frame and this document disagree, this document is right.

- Menu: a sidebar group "Production" with Orders, Stock, a collapsible "Catalog" (Parts, Products,
  Plates, Filaments) and the M3 group "Scheduler" (Print blocks, Schedules). "Setup" keeps Printers and
  places, Printer models, Access and Farm settings. On a phone, "More" lists the same tree (`nav`,
  `nav-phone`). The whole menu is reviewed again later.
- The page for named colours and filament profiles is called "Filaments", with a section list on the
  left: Named colours, Filament profiles (`colours-named`, `colours-profiles`, `colours-link`).
- The farm's Spoolman is set on a tab "External services" of Farm settings, the eighth tab. It holds
  one Spoolman; "Add a Spoolman" is disabled with its reason when one exists, and a table shows which
  Spoolman each printer uses (`ext-services`, `ext-down`, `ext-empty`). A printer on another Spoolman
  shows a warning on its page (`printer-spoolman-warning`).
- The switch "Stock" sits in Farm settings > General > Features beside "Print blocks"
  (`general-features`, `parts-list-nostock`, `batch-close-nostock`).
- In the order detail, the batch column "Have" is «Маємо» in Ukrainian.
- On a phone, the Farm settings tab bar scrolls sideways (hidden scrollbar, a fade on the right edge),
  segmented controls fill the width and wrap into rows, and spool weights never wrap.

Not reviewed one by one with the owner, and built as drawn: `orders-list`, `stock-history`, the empty
states of the catalog pages, the English text, and most phone frames.

Still open:

- The live example of the scheduler settings' "Walking down the list" on the real queue (M3 screens,
  screen 2) needs the engine's candidates over M2a's orders and plates. How it reads them is not
  decided (plan Task 15).
- The spool card writes the colour as a word ("PLA, mustard"). Whether that word is the filament's
  named colour, and what it says when there is none, is not decided.
