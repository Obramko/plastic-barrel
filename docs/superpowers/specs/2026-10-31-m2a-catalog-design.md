# M2a catalog: design

Status: designed with the owner on 2026-10-31 and revised on 2026-11-02 for prints that serve
several orders (decision 13, 3.8). Nothing here is built yet. It is the first third of
milestone M2 ({11.3} of the main design, `2026-10-25-farm-manager-design.md`), which is split into M2a
catalog, M2b files and printing, and M2c queues and their consequences. Backlog item {12.4ar} points here.

M2a covers parts, products, plates, orders with batches, margins and stock, the colours and filament
mappings these need, and the input M3 reads from them. It does not upload or analyse gcode (M2b), and it
does not clear plates, record rejects, repeat prints or recover after a restart (M2c). Section 9 lists
what those two must know.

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
4. An order may set, for each part, which colours are allowed (any number of values) and whether mixing
   is allowed. With mixing, a print may start on one allowed colour and continue on another when the
   spool runs out. Without it, the print needs enough filament of one allowed colour on the spool, or a
   replacement of that same colour within reach.
5. A part printed in several colours by design has colour roles ("body", "ears"). A plate maps each of
   its filament slots to roles, and an order sets colours per role, each role with its own mixing flag.
   A part with one role shows no roles in the UI.
6. Parts whose colour mixed during a print go to stock as mixed, with the set of filaments used, and only
   orders that allow mixing and accept all of those filaments take them.
7. A colour rule has one of four modes: any filament; named colours of the farm (the default in the
   picker); close to a hex value within a threshold; exact Spoolman filaments. Stock records the actual
   filament of each role, and the mode is only a filter applied when stock is matched to an order.
8. A margin on a BOM line is either a percentage or a fixed number of parts per batch, chosen per line.
   An order can override it per part. An order for loose parts sets its margin on the order.
9. When a batch has enough good parts it stops asking for prints, but a person closes it. On closing,
   that person decides whether the parts beyond the required quantity go into the box or back to stock.
10. One order is one product or one part ({3.9}). Several things for the same customer are several
    orders.
11. An order has one deadline, as `SchedulerOrder.deadline` has. An early first box is a separate order.
12. There is no stock of complete kits. "There are 10 spare cat wands" adds 10 handles, 10 feather clips
    A and 10 feather clips B to part stock.
13. One print may deliver parts to batches of several orders: people print in kits, a cat wand handle
    and a scratching post base on one bed (2 November 2026, main design {4.3.18}). A run carries an
    allocation of its parts to batches (3.8).

Backlog items that came up: an order group (12.4as), creating several orders at once with a date and a
quantity each (12.4at), and an integration with the Orca slicer's cloud (12.4au).

## 2. The model

The running example is the cat wand toy: one handle, one feather clip A and one feather clip B. The
farm has printers Luna, Mittens, Tiger and Socks.

### 2.1 Parts and roles

A part is a printable piece: a name, an optional picture and an archived flag. The picture is stored
with the file storage layer (consumer `part`, role `picture`); M2b fills it from a plate thumbnail when
the part has none.

Every part has at least one colour role, ordered. A part created by hand gets one role with an empty
name, which the UI never shows. The laser mouse has two: "body" and "ears". A role in use by stock, an
order or a plate version cannot be removed; renaming is always allowed. **[default]**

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

A filament profile is a slicer's filament preset as it is named in the gcode, together with the
material the file states for it. Each filament profile has a set of compatible Spoolman filaments. M2b
creates filament profiles as it reads files; a person can also add them by hand.

Both maps change in two places: on their own screens, and in the spool picker of decision 2, which
saves the new link, or saves nothing when the person chooses "this time only".

A manual filament (one entered on a printer without Spoolman, I18 of the M3 plan) has no Spoolman id.
It never appears in the maps and counts as an unknown filament everywhere below. **[default]**

### 2.5 Plates and plate versions

A plate has a name, the printer profile it was sliced for, the tags a printer must have, an archived
flag and its versions. The profile is required: a plate without one never fits a printer, as the M3
contract says. Several plates may yield the same part.

A plate version is immutable once created. It holds:

- its number and when it was created;
- its yields: how many of each part one print gives (a "Wand handles x4" version yields 4 handles);
- its filament slots: the slot index as the file numbers it, the filament profile, and the grams the
  slot uses;
- its role map: for every role of every part it yields, the slot that prints that role;
- the print time and first-layer bed temperature;
- its file, attached through the file storage layer by M2b with roles `original` and `marked`.

New work uses the newest version; queued and running work keeps the version it was created with
({4.11.4}). A re-sliced file may change the yields, which is why yields belong to the version.

In M2a a person can create a version by hand, with yields, slots and a role map but no file, so the
catalog can be set up before M2b. A version without a file is never printable and never reaches M3.
**[default]**

When a plate's slots and a part's roles are both single, the role map fills itself. When a plate has two
slots and the laser mouse has two roles, the person maps them once per version; a new version copies
the previous map when its slot count is the same. **[default]**

### 2.6 Orders

An order has a name, a queue, a priority within the queue (1 is highest), an optional deadline, an
optional customer, a target and a state. The target is a product with a number of kits or a part with
a number of parts, plus a batch size in the same unit.

Per part of the target the order may hold:

- a margin override (for a part order, the only margin);
- one colour rule per role: a mode, the values, and the mixing flag.

A role with no rule accepts any filament. The modes and their values:

| Mode | Values | Accepts |
|---|---|---|
| `any` | none | every filament |
| `named` | named colours | every filament mapped to one of them |
| `hex` | hex values | every filament whose Spoolman colour is within `colourMatchDeltaE` of one of them |
| `filament` | Spoolman filament ids | those filaments only |

While a person edits a rule, the form previews what it accepts: the matching Spoolman filaments with
their colour swatches, and the spools of those filaments on hand with their remaining weight. For a
`hex` rule the preview follows `colourMatchDeltaE` as it changes, so the person sees which blacks are
still in and which drop out.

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

Stock is a set of lots. A lot is a part, the filament of each of its roles, a count and, optionally, the
batch that holds it. A lot without a batch is free stock; a lot with one is reserved for that batch or
printed for it, which are the same thing for counting.

The filament of a role is one of:

- one Spoolman filament id;
- several filament ids, when the colour mixed during the print (decision 6);
- a named colour, when a person entered stock by hand and knew only the colour; **[default]**
- unknown.

Every change to a lot is a movement with a reason (`printed`, `reserved`, `released`, `boxed`,
`corrected`, `cancelled`), the batch, the print run when there is one, the person when there is one, and
a note. Counters are sums of movements, so the history explains every number. **[default]**

A lot matches a colour rule as follows:

| Lot filament | `any` | `named` | `hex` | `filament` |
|---|---|---|---|---|
| one filament | its named colour is listed | its hex is close enough | it is listed |
| mixed filaments | only with mixing on | every one matches, and mixing is on | the same | the same |
| a named colour | it is listed | no | no |
| unknown | no | no | no |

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
batches want the same lot, they take it by queue priority, then order priority, then the order's age;
within a batch, older lots go first. **[default]**

### 3.4 Good parts landing

A print run delivers its good parts by its allocation (3.8): each line to its batch. When that batch is
complete or closed, the line's parts go to the next open batch of the same order that needs that part
and accepts the filament; when there is none, to free stock. **[default]** Parts the run allocated to no
batch land in free stock, and 3.3 hands them on. When a run delivers fewer good parts than it
allocated, the lines lose parts as 9.2 says for rejects.

### 3.5 Closing a batch

A person closes a complete batch. The closing dialog shows the parts beyond the required count per part
and offers "in the box" or "back to stock", with stock as the preselected choice. **[default]** The
required parts leave the system as `boxed`. Extras going back to stock leave from the most recently
printed lots. **[default]**

A person may also close a batch that is still open, after a confirmation that says what is missing. The
missing parts are not printed for it. **[default]**

### 3.6 Changing and cancelling an order

Priority, deadline, queue, customer, colour rules and margins can change at any time. A colour rule
change releases reserved lots that no longer match back to free stock. The quantity can change but
not below the quantity of the batches already closed. A new batch size applies to batches not opened
yet. **[default]**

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
for the spool the run starts with. A part may split between batches and orders: of six A clips, two go
to batch 2 of the cat wands and four to batch 1 of another order. What no batch takes is allocated to
none and lands in free stock.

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

## 4. Settings

| Key | Levels | Default | Description |
|---|---|---|---|
| `colourMatchDeltaE` | farm, order | 5 | How far a filament's colour may be from a hex value in a `hex` colour rule, as CIEDE2000 difference. 1 is barely visible; 10 is a clearly different shade. **[default]** |

## 5. Permissions

| Permission | Allows | Built-in roles **[default]** |
|---|---|---|
| `catalog.manage` | parts, products, plates and versions, customers, named colours | admin |
| `filaments.map` | saving a filament profile link or a filament's named colour, also from the spool picker | admin, operator |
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
- List and create filament profiles; link a Spoolman filament to a profile or unlink it.
- Given a filament profile and a Spoolman filament, say whether they are linked, not linked, or unknown
  because the profile has no links at all.
- Preview a colour rule before saving it: the filaments it accepts and the spools of them on hand, for
  any mode and any `colourMatchDeltaE`.
- List, create, change and archive plates; create a plate version by hand; read every version.
- Create, change, pause, resume and cancel orders; read an order with its batches, their counts and
  their remaining demand.
- Close a batch with the extras choice.
- Read stock per part, per lot and per filament; correct a lot or add one by hand, with a note; add
  stock as kits of a product ("10 spare cat wands" adds the BOM quantities of each part).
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
Colour makes three of the types differ from the plan; Phase 7 of M3 is corrected to match.

| Item in the M3 plan | M2a provides |
|---|---|
| `SchedulerPlate.id`, `versionId`, `name` | the plate and its newest printable version |
| `SchedulerPlate.profileId` | the plate's printer profile, always set |
| `SchedulerPlate.requiredTags` | the plate's tags |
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
  filamentG: number;
}

/** Which slot prints which colour role of a part the plate yields. */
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
  // as before, plus:
  /** The Spoolman filament of the spool; null for a manual filament. */
  filamentId: string | null;
}
```

M2a resolves every mode into filament ids before M3 sees it: named colours through the colour map, hex
values through Spoolman's filament colours and `colourMatchDeltaE`, filaments as they are. M3 never
reads colour names or hex values.

A spool suits a slot of a plate for a part's role when its filament is in the slot's compatible set
and in one of the role's groups. When `compatibleFilamentIds` is null, M3 treats the slot as needing a
person: it may reserve such a plate only for a start that a person confirms, where the spool picker of
decision 2 runs. **[default]** Without mixing, a predicted runout needs a replacement spool in the same
group; with mixing, any group will do.

A plate may serve several orders (decision 13). The types above do not change for it: the engine
allocates a plate's parts across `SchedulerOrder.demand` (scheduler design 9.5), and a part goes to an
order only when the loaded spool suits that order's rule for every role of the part. The allocation
travels with the reservation to the dispatch job, which turns it into batches (3.8).

What Phase 7 of M3 changes in code: `model.ts` takes the types above; `candidates.ts` (`fits`,
`consume`, `surplus`, and the allocation of the engine plan for plates that serve several orders,
`docs/superpowers/plans/2026-11-02-multi-order-plates.md`) matches spools against slots and role rules
and counts demand per `PartDemand`;
the runout advice of Phase 6 reads `mixing`; the explanations gain "no loaded filament matches the
order's colours" and "filament profile has no compatible filaments yet".

## 8. Data

New tables, each with `describeTable` in its migration: `customers`, `parts`, `part_roles`, `products`,
`bom_lines`, `named_colours`, `colour_filaments`, `filament_profiles`, `filament_profile_filaments`,
`plates`, `plate_versions`, `plate_version_parts`, `plate_version_slots`, `plate_version_roles`,
`queues` (name and priority only, see 9.2), `orders`, `order_parts`, `order_colour_rules`, `batches`,
`batch_parts`, `stock_lots`, `stock_movements`. Settings at the `order` level use the existing
`setting_values` table. `docs/schema.md` is regenerated with them.

## 9. What M2b and M2c must know

### 9.1 M2b, files and printing

- A plate version gets its file through `attach` with roles `original` and `marked`; its thumbnail with
  role `thumbnail`. Uploading a file creates a version; a byte-identical file costs nothing.
- Reading a file fills the version: print time, bed temperature, the filament slots with each slot's
  filament profile name, material and grams, the object names for the object-to-part map (from which
  the yields follow), and how each slot is fed when the file says so (tool, multi-material lane, pause
  change). It creates filament profiles it has not seen.
- The role map of 2.5 is part of confirming an upload, next to the object-to-part map.
- A print run records the plate version, its allocation (3.8) and its yields, so 3.1 can count running
  work. `RunningPrint` carries the allocation too.
- A run records the filament of every slot it printed with, and every spool change during the print,
  so the parts it delivers carry the right filament per role (one id, or several when mixed).
- The spool picker of decision 2 lives where spools are chosen: loading, a spool swap, a start
  confirmation. It lists compatible spools first and every other spool after them, marked unknown or
  incompatible, and calls the link capabilities of section 6 when the person saves.

### 9.2 M2c, queues and consequences

- M2a creates the `queues` table with a name and a priority, because an order needs a queue. M2c adds
  the printers that serve it, the parts order (`balanced_kits` or `part_by_part`), the customer and the
  location.
- Clearing records good parts through "record good parts from a run"; a reject marked at clearing or
  later takes parts back through the same capability, which may reopen a complete batch (2.7). When a
  run allocated one part to several batches, a reject takes the part from the batch whose order came
  last in the allocation, so the order that set the plate's rank keeps its parts. **[default]** A reject
  on a run whose batch is closed changes only stock: if the parts went to stock, the lot shrinks; if they
  went into the box, nothing changes. **[default]**
- Rejects go back into demand by themselves, because a lower `have` raises `remaining` (3.1), unless
  the margin covers them.
- A repeat outside the queue ({4.2.10}) has no batch; its good parts go to free stock and from there to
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
  mixing.
- Resolving modes into filament ids is tested with a fake Spoolman filament list: a named colour with
  two filaments, a hex value near two of three blacks, a filament no longer in Spoolman.
- The M3 input builder is tested against M3's own engine fixtures: a laser mouse order with grey or
  black bodies and pink ears, plates for Luna and Tiger, and spools that do and do not suit.

## 11. Values the owner did not rule on

Each of these is **[default]** and can be changed. The owner approved all of them on 2026-10-31, adding
the rule preview to `colourMatchDeltaE` and the later mapping of external prints. The rows on a run's
allocation and rejects on a split run came with decision 13; the owner approved them on 2026-11-02.

| Topic | Value |
|---|---|
| Roles in use | cannot be removed; renaming is allowed (2.1) |
| Customers | a name; on products and orders, an order takes its product's customer (2.3) |
| Manual filaments | not in the maps; count as unknown filament (2.4) |
| Plate versions without a file | allowed in M2a, never printable (2.5) |
| Role map | fills itself for one slot and one role; copied to a new version with the same slot count (2.5) |
| Order states | `active`, `paused`, `done`, `cancelled`; paused gives M3 no demand (2.6) |
| Stock by named colour | a hand entry may name a colour instead of a filament (2.8) |
| Stock history | movements with a reason; counters are sums (2.8) |
| Open batches | no limit beyond the covering rule (3.2) |
| Who takes free stock first | queue priority, then order priority, then order age; older lots first (3.3) |
| Parts landing on a finished batch | next open batch of the order that accepts them, else free stock (3.4) |
| A run's allocation | fixed when the run is created; parts no batch takes go to none and land in free stock (3.8) |
| Rejects on a split run | taken from the batch whose order came last in the allocation (9.2) |
| Extras choice | preselected "back to stock"; extras leave from the newest lots (3.5) |
| Closing an open batch | allowed after a confirmation (3.5) |
| Order changes | quantity not below closed batches; batch size applies to unopened batches; a colour change releases lots that no longer match (3.6) |
| Cancelling | lots return to free stock; running prints finish and go to stock (3.6) |
| `colourMatchDeltaE` | 5, farm and order levels, with a preview of what a rule accepts (2.6, section 4) |
| Permissions | five permissions and their built-in roles as in section 5; reading needs only a sign-in |
| Slots with no compatible filaments | only a start a person confirms (section 7) |
| Rejects on a closed batch | change stock only (9.2) |
| Repeats | parts go to free stock (9.2) |
| External prints | none without a plate until a person maps one from history; recognised ones like a run (9.2) |
