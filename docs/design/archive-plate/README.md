# Archiving a plate that queue rows print: the owner's decisions

The owner found that a plate standing in a queue row as a variant could be archived with no question, and
the row then kept listing it. These decisions were made on 24 November 2026, one question at a time, with
drawn A | B frames. The frames here are screenshots of the built dialog on a test stand: the cat wand toy's
handle plates, the Day and Night queues of the cat room, the Cat 220 and Kitten 180 profiles.

## The dialog

`archive-remove`, `archive-replace`. "Archive" on a plate's page asks first when queue rows print the plate.
It lists those rows: the parts, the queue and its location or printer, the order and what is left, the
row's plates with "this one" on the plate being archived. The person chooses "Remove it from the rows" or
"Replace it with another plate", or cancels. A plate in no row is archived at once, as before.

- A row left with no plate after "Remove" leaves its queue, and the dialog says so on that row. An order's
  parts that are still needed show on the order page, and "Put into queue" sets them up again. **[owner]**
- "Replace" offers the plates of every printer profile that make the same parts, the archived plate's own
  profile first. Moving a farm to a new printer model is when this matters: the new model's plate takes the
  old one's place in every row. **[owner]**

## Calls made without the owner

- One choice covers every row of the plate. A person who wants a different outcome in one queue edits that
  row afterwards.
- Done rows count too: they reopen when a print fails or a part is rejected, so they must not keep an
  archived plate either.
- A replacement already in a row is not added twice; the archived plate just leaves that row.
- The replacement list holds plates whose printable version makes the same parts. A plate with no file to
  print is not offered.
- When no other plate makes those parts, the dialog offers no choice and says the plate leaves its rows.
- Archiving with rows takes the permission to change those rows (`queues.rows`, or `prints.start` for a
  printer's own queues), besides `catalog.manage`.
- There is no way to archive several plates at once, so the dialog covers one plate.
- The queue screen marks a plate that is already archived in a row (data from before this change) with
  "Archived", so a person sees it and removes it.
