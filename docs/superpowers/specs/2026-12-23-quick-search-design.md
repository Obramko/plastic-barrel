# Quick search

Status: settled with the owner on 23 December 2026 in five questions; section 9 lists what the session decided
by itself. It is the search part of F117 in the public release design and replaces the "Later" of the style guide's
quick search row.

One field finds a page, a printer, an order, a product, a part, a plate, a customer or a queue by a few letters of
its name and opens it.

Example: Socks presses Ctrl+K on the farm page and types "mou". The list shows the printer Mouse, printing, the
order "Laser mice for December", the product "Laser mouse" and five of its eleven plates. The first row is chosen
already, so Enter opens Mouse.

## 1. Opening it

- Ctrl+K, or Cmd+K on a Mac, on every page with the menu, from inside a text field too. The key is read by its place
  on the keyboard, so it works with a Ukrainian layout. Pressing it again closes the search.
- On a computer: a "Search" button in the sidebar under the logo, drawn as a field. The shortcut always stands in it,
  "Ctrl K" or "⌘ K" by the computer, so whoever sees the button learns the keys. There is no hint that pops up.
- On a phone: a fifth button "Search" in the bottom bar, between Notifications and More.
- While another dialog is open the shortcut does nothing, so a half-filled form stays where it is.
- The walk-through and a kiosk have no search. A kiosk has no keyboard, shows every printer on its first screen and
  may see nothing else the search could find.

On a computer the search is a dialog in the upper part of the window; on a phone it fills the screen with the field
at the top. Escape, the close button and a click outside close it, and focus returns to where it was.

The code loads when the search first opens. Until it arrives a plain field stands in its place, and what is typed
there stays.

## 2. What it finds

| Section | Matches | Second line | On the right | Opens | Needs |
|---|---|---|---|---|---|
| Pages | names in the menu, in English and Ukrainian | | | the page | what the menu needs |
| Printers | name | | state, live | the printer | `printers.view` |
| Orders | name | customer | "12 of 40", or paused, done, cancelled | the order | `orders.view` |
| Products | name | customer | | the product | `catalog.view` |
| Parts | name | | | the part | `catalog.view` |
| Plates | name; printer profile as a second match | printer profile | | the plate | `catalog.view` |
| Customers | name | | | the customers list on Products, at that customer | `catalog.view` |
| Queues | name; location or printer as a second match | location or printer | | the queue on Queues, or the printer's Queues tab | `queues.view`; a printer's queue also `printers.view` |

A customer has no page yet. When one exists, the customer's row leads there.

Archived printers are never found. Archived products, parts, plates and customers, and done and cancelled orders,
come after the others of their section and say what they are.

The search only opens things. Actions such as pausing a printer are left for later.

## 3. Matching

- Case does not matter, in either alphabet. Every kind of apostrophe is the same, "×" is "x", "ґ" is "г".
- The text is split into words. Every word must be found somewhere in the name, in any order: "lid mouse" finds
  "Laser mouse: lid ×9". A plate and a queue also match by their second line, as long as one word is in the name
  itself, so "manual mouse" finds the Manual queue of Mouse and "mouse" alone does not list it.
- Within a section, names that start with the text come first, then names with a word that starts with its first
  word, then the rest. Equals go by name, orders by the newest.
- When nothing at all matches, the text is tried again as if typed in the other keyboard layout: "ьщгіу"
  is "mouse" typed with the Ukrainian layout on. The list then says which text it searched for.
- `%`, `_` and `\` are ordinary characters.

## 4. How results are shown

A setting "Search results", for the farm and for each person, default "By section":

- **By section**: the sections in the order of the table above, empty ones left out, up to 5 rows each. "8 more"
  under a section shows the rest, up to 20.
- **One list**: every row together, the best match first, the section's order between equals, and what the row is
  on its right. The first 20, then "Show more".

When a section has more than 20 matches, a line says "20 of 57, type more to narrow it".

The setting sits in Personalisation, on Farm settings and on the account page, like Animations.

## 5. States

| State | What shows |
|---|---|
| Nothing typed | "Type part of a name: a printer, a plate, an order, a page." |
| Searching | the previous results stay; the first time, "Searching…" |
| Nothing found | "Nothing found for “mouce”." |
| Failed | "Could not search the farm." in place of the server's part; pages are still found |
| Enter before the results for the typed text are there | the search waits for them, then opens the first one |

## 6. Keyboard and assistive technology

Focus stays in the field. Up and Down move the choice, Enter opens it, Ctrl+Enter or a middle click opens it in a
new tab. The field is a combo box that controls a list box with named groups; the number of results is announced.
Rows are at least 44 px high.

## 7. The server

`GET /api/search?q=` answers for whoever is signed in, with the sections their permissions allow and nothing about
the others. `q` is 1 to 100 characters. The answer:

- `query`: the text that was searched, which differs from `q` after a change of layout;
- `sections`: in the order of the table, each with `kind`, `total` and up to 20 `hits`; a hit has `id`, `name`,
  `match` (`start`, `word` or `inside`), and the fields its kind needs.

Pages are found in the browser, which knows the menu. Printers come from the server's memory, the rest from
PostgreSQL with one query per kind. Names are compared as they are read, without an index: a farm has thousands of
plates and orders, not millions, and an index of letter groups needs an extension the database's owner must install.
The goal is an answer under 50 ms with 5,000 plates and 5,000 orders on the development database.

The browser asks 150 ms after the last letter and drops an answer that is no longer wanted.

## 8. Not in it

Actions, recently opened things, spools, filaments, printer models, people, notifications, single settings, one-off
files, and a page of search results.

## 9. Decided by the session

- The other keyboard layout is tried only when nothing matches as typed.
- Pages are found by their names in both languages, whatever the language of the interface.
- Pages come first in "By section", since few match and they are what a person types in full.
- Five rows per section, twenty at most.
- Archived printers are left out; other archived things are found last.
