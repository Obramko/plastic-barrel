# Pick objects on a picture of the bed in "Link the file" (P28, 12.4bj): plan

> **For agentic workers:** follow superpowers:test-driven-development task by task.

**Goal:** a plate whose object names do not say what they are (`object_1` to `object_6`, three wand
handles and three feather clips) can still be linked right. "Link the file" draws the file's objects on
a picture of the bed, numbered, and a person picks objects there to give them a row of their own, with
its own part.

**Today:** the dialog groups objects by their name without the number (M2b screens README, decision 2):
`object_1 … object_6` is one row and gets one part. `link-bedmap` in `docs/design/m2b` showed the idea
and went to the backlog. The file's objects carry their outlines (`analysis.objects[].outline`), and
the confirm body already maps each object on its own, so the server needs no change.

**Shape:**

- The rows stay grouped by name by default. A picked row holds the objects a person picked on the bed;
  the name rows lose them, and a name row left empty goes away.
- The picture is P27's `BedPicture`, beside the rows on a computer and above them on a phone, shown when
  at least one object has an outline. Picking toggles an object; under the picture a row of number
  buttons does the same for a keyboard. With objects picked, **Give them a row** makes the row; it starts
  with the part the first picked object had, so nothing changes until the person picks a part.
- Each row says which numbers on the bed it holds. A picked row has **Put back**, which returns its
  objects to their name rows.
- The proposal maps each object. When it maps objects of one name to different parts (the previous
  version was linked with picked rows), the dialog opens with those objects already in rows of their
  own, so a re-slice keeps the split.

## Decisions taken alone

1. **Rows by name stay the default**, and picking only splits them. One select per object, as
   `link-bedmap` drew it, would make a plate of 30 handles 30 selects.
2. **The picture draws the area around the objects**, not the printer's bed. The candidate profiles carry
   no bed, and the layout of the objects is what tells them apart.
3. **The file's thumbnail stays where it is**, at the top of the dialog next to what the manager read.

## Tasks

1. `features/files/objectGroups.ts`: `applyPicks(objects, picks)` (name groups minus the picked
   objects, picked rows, numbers, labels, file order) and `proposalPicks(objects, objectMap)`. Unit tests.
2. `LinkFileDialog`: picks in state, `groups` from `applyPicks`; the picture, the number buttons,
   **Give them a row**, **Put back**, the numbers on each row. Tests in `Files.test.tsx`.
3. Docs: the "Link the file" page in `docs/user` (en, uk, stamped), a new shot; `pnpm i18n:extract`.
