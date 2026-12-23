# Quick search Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** One field on Ctrl+K, in the sidebar and in the phone's bottom bar finds a page or a farm object by name and opens it.

**Architecture:** Core holds the pure text rules (folding, words, layouts, how well a name matches). A search repository applies the same rules in SQL for orders and the catalog; printers and queues are few and matched in memory. One route answers all of it by permission. The web app loads the dialog on first open and matches its own pages with the core rules.

**Tech Stack:** TypeScript, Kysely, Fastify and TypeBox, React 19, React Aria Components 1.22 (`Autocomplete`, `SearchField`, `ListBox`), TanStack Router and Query, Lingui, vitest.

**Spec:** `docs/superpowers/specs/2026-12-23-quick-search-design.md`

## Global Constraints

- Opens things only; no actions. No search on a kiosk or in the walk-through. No migration, no PostgreSQL extension.
- `q` 1 to 100 characters; 20 hits a section, 5 shown; 150 ms after the last letter; under 50 ms with 5,000 plates and 5,000 orders.
- Archived printers never; other archived things and closed orders last, and marked.
- Setting `searchResults`: `sections` (default) or `list`, scopes farm and user.
- Ukrainian UI words: Пошук; Результати пошуку; За розділами; Одним списком.
- The dialog's code loads on first open; `pnpm size:web` stays within the budgets.
- Tests one worker under `nice -n 19`, only the touched files. Examples are cats and cat toys.

## What changed while building

- The dialog is a hand-written combo box after the ARIA pattern, not React Aria's `Autocomplete`: that one
  chooses the first row only after plain typing and drops it after a paste or Backspace, so Enter would open
  nothing or a row of the text before.
- The field belongs to the frame and only the results load on opening, so there is no stand-in field: what is
  typed, the cursor and an input method stay as they are.
- `/queues` takes `location` beside `queue`, since the page needs the location to pick its tab.
- `madeQuantity` moved to core under its own name; there is no `orderProgress`.
- The setting has a commit of its own.

## Review Focus

- Enter pressed right after fast typing opens the first result for the typed text, not for the text before it. Task 5.
- Ctrl+K with a Ukrainian layout on, where `event.key` is "л", opens the search and not the browser's own. Task 4.
- Letters typed while the dialog's code is still loading are in the field when it arrives, with the cursor after them. Task 4.
- A search for `100%` or `a_b` finds only names with those characters. Task 2.
- A person without `orders.view` learns nothing of an order's existence, `total` included. Task 3.

---

### Task 1: Text rules (core)

**Files:** Create `packages/core/src/search/text.ts` and `text.test.ts`; export from `packages/core/src/index.ts`.

**Interfaces:** Produces
`type SearchMatch = 'start' | 'word' | 'inside'`;
`foldText(text: string): string` (lower case; `’ʼ‘´` and the backtick become `'`, `×` becomes `x`, `ґ` becomes `г`; runs of spaces become one, ends trimmed);
`searchWords(text: string): string[]` (folded, split at spaces, each once);
`otherLayout(text: string): string | null` (the same keys on the other layout, Ukrainian ЙЦУКЕН and US QWERTY, by the alphabet of its letters; null for mixed letters or no letters);
`matchOf(text: string, name: string, aside?: string): SearchMatch | null` (null unless every word is in the name or the aside and at least one is in the name; `start` when the folded name starts with the folded text; `word` when a word of the name starts with the first word, a word beginning after anything that is not a letter or a digit).

- [x] Tests: `foldText('Вудочка з ПІР’ЯМ ×4')` is `"вудочка з пір'ям x4"`; `foldText('Ґудзик')` is `'гудзик'`; `otherLayout('ьщгіу')` is `'mouse'`, `otherLayout('rsn')` is `'кіт'`, `otherLayout('кіт cat')` and `otherLayout('220')` are null; `matchOf('lid mouse', 'Laser mouse: lid ×9')` is `'word'`, `matchOf('las', 'Laser mouse')` is `'start'`, `matchOf('ouse', 'Laser mouse')` is `'inside'`, `matchOf('dog', 'Laser mouse')` is null; `matchOf('manual mouse', 'Manual', 'Mouse')` is `'word'` or better, `matchOf('mouse', 'Manual', 'Mouse')` is null.
- [x] Run them, see them fail; implement; pass; commit `feat(core): the text rules of the quick search`.

### Task 2: Search repository (db)

**Files:** Create `packages/db/src/search.ts` and `search.test.ts`; move `escapeLike` from `colours.ts` to `packages/db/src/words.ts` and use it in both; add `some(ids: readonly string[]): Promise<OrderWithNeeds[]>` to `packages/db/src/orders.ts`; export from `index.ts`.

**Interfaces:** Consumes Task 1. Produces
`type StoredKind = 'order' | 'product' | 'part' | 'plate' | 'customer'`;
`interface StoredHit { id: string; name: string; match: SearchMatch; archived: boolean; aside: string | null }` (`aside` is the customer of an order or a product, the printer profile of a plate; `archived` is true for a done or cancelled order);
`class SearchRepository { find(kind: StoredKind, text: string): Promise<{ total: number; hits: StoredHit[] }>; queues(): Promise<StoredQueue[]> }`;
`interface StoredQueue { id: string; name: string | null; preset: QueuePreset | null; owner: { kind: 'location' | 'printer'; id: string; name: string } }`, without the queues of archived printers.

One query per call: the folded name in SQL (`translate(lower(name), …)`), `LIKE` for each word, the rank as a `case`, `count(*) over ()`, `limit 20`. Order: not archived, rank, then `created_at` descending for orders and `lower(name)` for the rest, then `id`. Only a plate matches by its aside.

- [x] Tests: each kind finds its row by a middle word in the other case, in Ukrainian and in English; a table of 12 names and texts gives the same answer in SQL as `matchOf`; `100%`, `a_b` and `\` match only themselves; an archived plate and a cancelled order come last; 25 matches answer `total: 25` and 20 hits; a customer's name does not find that customer's order; a plate is found by a word of its name with a word of its profile, and not by the profile alone.
- [x] Run, fail, implement, pass, commit `feat(db): search orders and the catalog by name`.

### Task 3: Route (api, sdk)

**Files:** Create `packages/api/src/search.ts`, `packages/api/src/routes/search.ts` and `routes/search.test.ts`; wire in `app.ts`, `main.ts` and `test-app.ts`; move `madeQuantity` and `orderQuantity` from `packages/web/src/features/production/OrdersView.tsx` to `packages/core/src/production/order-progress.ts` as `orderProgress(order): { made: number; quantity: number }`; regenerate `packages/sdk`.

**Interfaces:** Consumes Tasks 1 and 2. Produces `GET /api/search?q=`, permission `authenticated`, closed to kiosks, answering
`{ query: string; sections: Section[] }` with sections in the order printer, order, product, part, plate, customer, queue, empty ones left out:
`{ kind, total, hits: Array<{ id, name, match, archived, aside: string | null, progress?: { made, quantity }, state?: OrderState, preset?: QueuePreset | null, owner?: { kind, id, name } }> }`.
A queue with no name of its own has `name: null` and its `preset`; its preset words in both languages (Manual, Ручна; Day, День; Night, Ніч; The rest, Решта; and queue, черга) live in `search.ts` for matching only.

- [x] Tests: an operator gets every section; a role with only `printers.view` gets printers and nothing else, `total` included; without `printers.view` a printer's queue is absent and a location's is there; an archived printer is absent; "ьщгіу" answers the mice with `query: 'mouse'`; the same text answers `query` unchanged when something matches as typed; "ручна mouse" finds the Manual queue of Mouse; an order carries 12 of 40; an empty `q` and one of 101 characters answer 400; a kiosk 403.
- [x] Measured with 5,000 plates and 5,000 orders in a throwaway database: 24 ms in the middle, 34 ms at worst; 44 ms when the text is tried on the other layout too.
- [x] Run, fail, implement, pass, `pnpm api:generate`, commit `feat(api): search the farm by name`.

### Task 4: Setting, buttons and shortcut (core, web)

**Files:** `packages/core/src/settings.ts` (`searchResults`, `SEARCH_RESULTS`, scopes `BOTH`), the settings schema in `packages/api/src/routes/settings.ts`, `features/settings/farmSettingsKeys.ts` and `Personalisation.tsx`; create `packages/web/src/features/search/QuickSearch.tsx` and `QuickSearch.test.tsx`; modify `packages/web/src/app/Shell.tsx`.

**Interfaces:** Produces
`QuickSearchProvider({ me, children })`, `useQuickSearch(): { open(): void }`;
`SearchDialog` loaded with `lazy`, props `{ me: Me; text: string; onText(text: string): void; onClose(): void }`.
The provider holds the text and draws a stand-in field with the same text until the dialog arrives.

- [x] Tests: the setting stores at farm and user and refuses at printer; the section in Personalisation saves `list` and goes back to the farm's; Ctrl+K and Cmd+K open it, also with `key: 'л', code: 'KeyK'` and from a text field, and the event is prevented; a second Ctrl+K closes it; nothing opens over another dialog; letters typed into the stand-in are in the dialog's field; focus returns on close; the bottom bar has five entries with Search third; the sidebar button reads "Ctrl K", and "⌘ K" on a Mac; `/walk` and a kiosk have none.
- [x] The bottom bar shares its width by content, so «Сповіщення» fits at 360 px. Check at 375, 360 and 320.
- [x] Run, fail, implement, pass, commit `feat(web): open the quick search from anywhere`.

### Task 5: Dialog (web)

**Files:** Create in `packages/web/src/features/search/`: `SearchDialog.tsx`, `pages.ts`, `results.ts`, `searchQuery.ts` and tests beside them; modify `router.tsx`, `ProductsView.tsx`, `CustomersPanel.tsx`, `QueuesView.tsx`, `QueueSection.tsx`.

**Interfaces:** Consumes Tasks 1, 3 and 4. Produces
`findPages(text: string, items: NavItem[]): PageHit[]` over a table of both languages' words for every `NavItem['to']` (a type keeps it complete);
`arrange(pages, answer, view: 'sections' | 'list', opened: ReadonlySet<Kind>): Row[]`;
routes `/products?customer=<id>` and `/queues?queue=<id>`, which open the right location, scroll to the row and focus it.

`Autocomplete` without a filter, `ListBox` with sections, rows as links through the router. Printer states come from the cached printers list through `StatusMark`.

- [x] Tests: `arrange` for both views, the 5 and 20 limits, archived last, equals in section order; "orders" and "замовлення" both find Orders in either language, and a page outside the person's menu is not found; the arrow keys and Enter open the second row; Enter before the answer waits and opens the first row of the new answer; the first row is chosen again after each answer; "8 more" opens the section and keeps the focus in the field; a failed answer still shows pages and says so; the layout line shows `query`; each kind of row leads to its address; Ctrl+Enter opens a new tab.
- [x] Run, fail, implement, pass, `pnpm i18n:extract`, Ukrainian messages, commit `feat(web): find anything on the farm by name`.

### Task 6: Render, documents, pull request

- [x] Render against the simulator and an own database at 1728, 1440, 390 and 375, both languages, each state of spec 5, both views, a name of 40 characters; run the style guide's Review.
- [x] `pnpm build:web && pnpm size:web`.
- [x] Style guide: the quick search row becomes a component row, the bottom bar gets Search; `docs/design/elements/README.md`; `docs/architecture.md`, "Where things live".
- [x] `docs/user`: a "Find anything" section in `daily-work/your-day.md` and the setting where Animations is described, English and Ukrainian, stamped; a new shot; retake every shot, since the sidebar and the bottom bar changed.
- [x] Move this plan to `plans/done/`; rebase on `origin/main`; touched tests and typechecks; open the pull request.
