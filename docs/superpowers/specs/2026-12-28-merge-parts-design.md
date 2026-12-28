# Merging parts

Status: the owner settled the decisions marked **[owner]** on 28 December 2026; the rest were made while
designing and are listed in section 9.

The cat wand and the scratching post use the same plug. Each toy was sliced on its own, so the catalog holds
"Wand plug" and "Post plug": two parts, two sets of plates, two needs. A print of one never helps an order for
the other. Merging says that they are the same thing, and from then on the farm has one part.

## 1. What the person does

They open the part they want to keep and press **Merge with another part** **[owner]**. The dialog:

1. lists the farm's other active parts with pictures and the products they go into, with a search. One or
   more can be picked;
2. asks which one stays once something is picked: the part whose page is open, unless they choose another.
   Its name and picture stay. A part without a picture takes the picture of a merged one;
3. pairs the colours when the parts have more than one, by name first and then by order. The person can
   change the pairs;
4. says what will change, in numbers and names, and what is in the way (section 4);
5. says that a merge cannot be undone **[owner]**, and merges on the confirming button.

After it they are on the page of the part that stayed.

## 2. The part that goes away

Every reference to it moves to the part that stays, in one transaction, and its row is deleted. The table
`part_merges` keeps its id, its name, when it was merged and by whom.

- A link to the old part's page, and `GET /api/parts/{id}` with its id, give the part that stayed.
- The page of the part that stayed names the merged ones under its own name. The quick search finds it by them.
- A file from the slicer whose object has the old name is known as the part that stayed: first by the object
  maps of the plates, which moved with everything else, and else by the old name in `part_merges`. An active
  part of that name wins over an old name.
- When a part that others were merged into is merged itself, their rows in `part_merges` follow it.

## 3. What moves and how

| Where | Only the merged part is there | Both parts are there |
|---|---|---|
| a product's line | the line names the part that stays | one line: the quantities add up, the margins join (below) |
| an order of one part | orders the part that stays | |
| an order's margin of a part | moves | the margins join |
| an order's colour rules | move to the paired colour | equal rules stay once; different ones are in section 4 |
| parts an order counted by hand | move | add up; a sum of 0 leaves no row |
| a row outside orders | the target moves | the targets add up |
| a row from an order | the cap moves | the caps add up; no cap on either means no cap |
| a row's colour rules | as an order's | as an order's |
| a plate version's yields and objects | move | the yields add up |
| a plate version's colour map | moves to the paired colour | the same slot stays once; different slots are in section 4 |
| a print's parts, yields and rejects | move | add up; lines for the same order become one |
| a pause of the part | the part that stays is paused | the pause that ends later holds |
| a waiting file's proposal, a filled bed, a chat proposal | name the part that stays | |

The farm has no stock of parts since migration `0125`, so there is none to join.

A print that runs now goes on. Its lines are rewritten like those of finished prints, and its parts count for
the part that stays.

The scheduler's log (`player_decisions`) keeps what it saw then, and goes after 30 days.

### Margins

Two margins of one product or order become one that prints as many spare parts as the two did:

- two counts add up;
- two percentages become the one that gives the same spares over both quantities, rounded up. No margin is 0 %;
- a count next to no margin stays;
- a percentage and a count do not fit in one margin: the product keeps the percentage.

An order with both parts never needs more than before the merge: where the joined margin would give more spares,
or a percentage met a count, the order gets a margin of its own with the exact number. So a finished order
stays finished. An active order may become done, when too many of one part cover what the other lacked.

## 4. What is in the way

A merge is refused while the two parts are told apart by colour **[owner]**. The dialog names each case, and the
button stays off:

- the parts have a different number of colours;
- an active or paused order needs both and their colour rules differ, such as a black top plug and a white bottom
  plug in one order. No rule next to a rule counts as different;
- a queue row that still has parts to make makes both, with different rules;
- a plate version whose files the farm still has prints the two from different slots. Deleting that version
  clears the way.

Different colours in different orders are fine: each order keeps its own rule. Finished and cancelled orders,
finished rows and versions without files never stand in the way; there the rule or slot of the part that stays
is kept.

A product that lists one part several times, each with its own colour, is a design of its own **[owner]**. With
it, this refusal can turn into two lines of the product.

## 5. The preview

The preview runs the merge in a transaction and rolls it back, so its numbers are those of the merge. It gives:

- the products by name, and for a product with both parts the quantity of the joined line;
- the plates, the active and paused orders by name, how many finished orders, how many queue rows, how many
  prints and how many of those run now;
- whether the part that stays will be paused;
- what is in the way.

The merge runs the same check again. A farm that changed between the two answers with a refusal.

## 6. The API

| Route | What it does |
|---|---|
| `POST /api/parts/{id}/merge/preview` | what merging `from` into the part would change; changes nothing |
| `POST /api/parts/{id}/merge` | merges; answers the part that stayed |

Both take `{ from: [{ partId, colours? }] }`, where `colours` maps a colour of the merged part to one of the part
that stays, and may be left out. 400 `same_part` for a part merged into itself or named twice, `archived_part` for
an archived one, `role_mismatch` for pairs that do not cover the colours once each; 404 `part_not_found`; 409
`merge_blocked` when something is in the way.

`GET /api/parts` and `GET /api/parts/{id}` carry `mergedNames`, the names of the parts merged into it.

After a merge the server announces each queue and order it changed, so open pages and the scheduler read them
again.

## 7. Permission

`catalog.merge`, a permission of its own **[owner]**: a merge rewrites orders and queues and cannot be undone.
Migration `0183` gives it to every role and token that holds `catalog.manage`. It includes `catalog.view`. No
kiosk holds it. The dialog names orders and queues in the way even to a holder without `orders.view` or
`queues.view`, as deleting a part does.

## 8. New tables that name a part

`packages/db/src/part-merge.ts` lists every column that holds a part or a colour of a part. A test reads the
foreign keys to `parts` and `part_roles` and the descriptions of jsonb columns from the migrated database and
fails for one the list does not have. A second test puts both parts into every listed table, merges them and
looks for the old ids in every table of the database.

## 9. Decided without the owner

- The references are rewritten. Keeping the old part and following a pointer on every read would touch each
  query about parts, and new code would forget it.
- Only active parts merge. An archived one is restored first.
- A pause of either part holds for the one that stays: nothing starts that a person had stopped.
- Two plates that made different parts and now make the same stay two plates. A file that fits both is told
  apart by its name, and otherwise waits for a person, as for any two such plates.
- Rows of one order that now make the same part stay as they are; they share the order's counter already.

## 10. Later

- The farm could suggest parts that look alike, by object names and by the outlines it keeps of a plate's
  objects.
- A part several times in one product, each with its own colour (section 4).
