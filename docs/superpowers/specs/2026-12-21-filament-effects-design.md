# Filament effects: design

Agreed with the owner on 2026-12-21. **[owner]** marks the owner's decisions, **[default]** the calls
made while writing this down.

## Why

A named colour is the hue only, so "Tabby Glow Orange" and "Tabby Matte Orange" both count as *Orange*.
An order for orange parts takes either, and the two parts look nothing alike. The owner tried the colour
suggestions on the farm's own filaments and found that colours without effects do not work in practice.
**[owner]**

The colour suggestions spec (`2026-12-21-colour-suggestions-design.md`) left effects to a spec of their
own. This is that spec. The numbers behind it are in `docs/research/2026-12-21-filament-effects.md`:
about a third of the filament names in a public database hold an effect word, and hardly any hold two.

## Goals

- A filament has an effect, separate from its colour: matte, silk, glow and so on. **[owner]**
- An order's or a queue row's colour rule can ask for effects, picked by hand as the colour is.
  **[owner]**
- Existing orders and rows keep working as they do now. **[owner]**
- The suggestions dialog finds effects as well as colours. **[owner]**
- A person sees the effect wherever they see a spool's colour. **[default]**

## Non-goals

- Several effects on one filament. A rare combination gets an effect of its own in the list. **[owner]**
- Pastel as an effect: it is a shade, so it belongs to the colour. **[owner]**
- Carbon as an effect: the material (PETG-CF) and its filter already cover it. **[owner]**
- Writing effects to Spoolman. They stay in the farm, as colour names do. **[default]**
- Effect words per maker. A word means the same for every maker. **[default]**
- Reading transparency from Spoolman's hex with an alpha part, and ticking effects in the filament list
  of a printer without spool tracking. See *Room left for later*. **[default]**

## Anti-goals

- An order that waits after the upgrade although nobody changed its rule.
- An effect that no person confirmed getting onto a filament.
- A start on a spool the farm knows is glow for a rule that asks for matte only. A filament the farm does
  not know is another matter, see the edge cases of *Effects in colour rules*.

## Approaches

**A. The effect inside the named colour.** "Glow orange" and "Matte orange" become named colours. No new
table and no new rule field, but the colour list multiplies by the effects, and an order for "any
orange" has to name each of them.

**B. The effect as a separate property.** A filament has a colour and an effect, and a rule asks for
each on its own. It needs a new list, a new rule field and a second suggestion. In return the colour
list stays short, and one rule can say "orange, any effect" or "any colour, matte".

The owner picked B. **[owner]**

## The effect of a filament

Every Spoolman filament is in one of three states:

| State | How it gets there | What rules see |
|---|---|---|
| not marked | nobody chose anything | ordinary |
| ordinary | a person chose **Ordinary** | ordinary |
| an effect | a person chose it or confirmed a suggestion | that effect |

No mark means ordinary. **[owner]** The first two states differ only for suggestions: a filament a
person called ordinary is not suggested an effect again. **[owner]**

A filament has at most one effect. **[owner]** Its effect does not depend on whether it has a colour
name.

## The list of effects

The list is the farm's own and works like named colours: add, rename, delete, other names. **[owner]** It
starts with these twelve. **[owner]** The words were agreed in English; the Ukrainian ones were added
here. **[default]**

| Name (en / uk) | Words that find it |
|---|---|
| Matte / Матовий | matte, matt, матовий |
| Silk / Шовковий | silk, satin, шовковий, шовк |
| Transparent / Прозорий | transparent, translucent, clear, прозорий, напівпрозорий |
| Glitter / З блискітками | glitter, sparkle, galaxy, magic, з блискітками, блискітки |
| Glow / Світний | glow, glowing, світний |
| Neon / Неоновий | neon, fluorescent, неоновий, флуоресцентний |
| Metallic / Металік | metallic, metal, металік |
| Wood / Дерев'яний | wood, дерев'яний |
| Marble / Мармуровий | marble, granite, мармуровий, мармур, граніт |
| Chameleon / Хамелеон | chameleon, shifting, хамелеон |
| Pearl / Перламутровий | pearl, перламутровий, перламутр |
| Thermochromic / Термохромний | thermochromic, термохромний |

- The twelve show in the reader's language until a person renames one; then everybody sees the new
  name. Queues the farm made by itself already work this way. A text the farm stores or sends to a chat
  uses the farm's language. **[default]**
- A word belongs to one effect, as its name or other name, compared without regard to case. A second
  effect with the same word is refused. A named colour may have the same word: "Transparent" can be
  both. **[default]**
- *Ordinary* is not in the list and cannot be renamed or deleted. An effect cannot be called "Ordinary"
  or «Звичайний». **[default]**
- Deleting an effect takes it off its filaments, which become not marked. Only work keeps an effect: one
  that the rule of an active or paused order names, or of a queue row with parts to make, cannot be
  deleted, and the refusal names the order, or the queue for a row outside orders. Finished and cancelled
  orders do not count. **[owner, 22 December]** Named colours follow the same rule.
- A deleted effect leaves the lists, the pickers, matching and the suggestions. Orders and rows that
  named it still show its name, as "Glow (deleted)". **[owner, 22 December]**
- No new rule can name a deleted effect, so a copy of a queue row that names one asks for another. An
  order or a row that names it already can be saved as it is. When such an order goes back to work, for
  example after a reject, the effect matches no filament until a person changes the rule or adds the
  effect again. **[default]**
- Adding an effect under the name of a deleted one brings that one back, with the other names given now
  and without its filaments. Old orders then name it as before. **[default]**
- Permissions are those of colours: `catalog.manage` for the list, `filaments.map` for giving a filament
  its effect. **[default]**

### Where it is on the Filaments page

A new section **Effects** comes after **Named colours** in the list on the left. **[default]** It has one
card per effect with its other names, its filaments and **Link a filament**, as a colour card has.
Linking a filament that has another effect moves it. Unlinking one makes it **Ordinary**, not "not
marked": otherwise the word in its name would bring the wrong effect back as a ticked suggestion.
**[default]**

The table **Filaments without a colour name** stays as it is. **Name it** opens the dialog with a second
field, **Effect**, under the colour, so a person who works by hand sets both at once. Left alone, it
stores nothing. **[default]**

## Effects in colour rules

A rule gets a third part after materials and colour: **effects**. It is either *any effect* or a list of
one or more, where *Ordinary* counts as one. **[owner]**

- The default is **Any effect**. The migration gives it to every existing rule. **[owner]**
- One choice covers the whole rule. "Orange or red, matte" takes matte orange and matte red. **[owner]**
- It works with the modes *any filament*, *named colours* and *close to a colour*. In the mode *exact
  filaments* there is no effect, as there is no material: the person already chose the filaments.
  **[owner]**
- A rule with *any filament* and effects takes every colour of these effects. **[default]**

What takes what:

| Rule asks for | Filament is ordinary or not marked | Filament is matte |
|---|---|---|
| any effect | takes | takes |
| Ordinary | takes | refuses |
| Matte | refuses | takes |
| Ordinary, Matte | takes | takes |

Edge cases, all **[default]**:

- A rule judges the filament before a print starts and when a spool is chosen during a pause. Finished
  parts are not judged again, as today.
- A printer with a hand-entered filament or an unknown spool takes every row, as it does today for
  colours. So a matte-only row can start there on a glow filament.
- A printer without spool tracking has a list of filament profiles, each linked to filaments. A row
  fits when one of these filaments suits the rule, as it does today for colours. A profile linked to no
  filament suits only rules with *any effect*.

### In the form

The effects are chips after the colour, in orders and in queue rows. **[owner]**

```
Accepted colours   (● Orange ×)  [+ Add a colour]

Effect
[Ordinary] [✓ Matte] [Glow] [Silk] [Glitter] [Any effect]
Only filaments with these effects are taken. Listed are the effects your filaments have.
```

- Several chips can be on at once. **[owner]** **Any effect** turns the others off, and picking one turns
  **Any effect** off. Turning the last one off brings **Any effect** back, so there is nothing to leave
  unfinished. **[default]**
- The chips are **Ordinary**, the effects that the farm's filaments have, and **Any effect**. **[owner]**
  An effect the rule already names stays visible when no filament has it any more. **[default]**
- While no filament has an effect and the rule names none, the group is hidden. **[default]**
- "This rule takes" under the form follows the effects at once. **[default]**
- **Copy to all parts** copies the effects too. **[default]**

### In lists

A rule reads "Wand handle: orange, red · matte (PLA)". The effect follows a middle dot, so it does not
look like another colour. With several effects: "orange · matte, glow (PLA)". *Any effect* adds nothing.
A queue row shows this line, so a waiting row says which effect it waits for. **[default]**

A change of effects in an order reaches its queue rows as a change of colours does, and a row whose rules
a person changed keeps them. **[default]**

## The effect next to a colour

Where the farm shows a spool's colour name, the effect follows it: "Orange · Glow". **[default]** That
covers spool labels, the start confirmation, the scheduler's reasons and the chat bots. An ordinary
filament adds nothing.

- A label that shows the filament's name from Spoolman stays as it is, since that name nearly always
  says the effect. A filament with an effect and no colour name adds nothing either.
- The search in the spool chooser and on the Filaments page finds a filament by its effect's name.

## Suggestions

The colour suggestions dialog gets the effects. The button becomes **Suggest colours and effects**, and
the same button is in the **Effects** section. It is there whenever the farm has its Spoolman list; when
there is nothing to suggest, the dialog says so. **[default]**

### Where a suggestion comes from

- **Word.** A word of the effect is in the filament's name as a whole word, without regard to case; the
  three kinds of apostrophe count as one. When words of two effects match, the farm suggests the one
  that comes first in the name. **[default]**
- **AI.** The connection that serves colour suggestions also names an effect. It may propose one that is
  not in the list. **[owner]**
- There is no hex signal: nothing in a hex tells matte from silk. The AI does see that Spoolman marks a
  filament as transparent, as it does today, and may name *Transparent* because of it.

When the word and the AI disagree, the row suggests the word's effect and says "AI says: Silk".
**[default]**

### The dialog

```
Suggested colours and effects                                                    ×
──────────────────────────────────────────────────────────────────────────────────
[✓] ● Whiskers Black          [Black   ▾]  + Effect            word "black" · hex
[✓] ● Tabby Glow Orange       [Orange  ▾]  [Glow            ▾]  colour: word "orange" · AI
                                                               effect: word "glow"
[ ] ● Tabby UV Change Purple  [Purple  ▾]  [New: Photochromic ▾]  colour: word "purple" · hex
                                           name [Photochromic ]  effect: AI
The colour is set, an effect is possible: 1 filament
The colour will not change. The farm remembers "Ordinary" and will not ask again.
[✓] ● Whiskers Matte Red       Red         [Matte           ▾]  word "matte"
──────────────────────────────────────────────────────────────────────────────────
                                                    [Cancel]   [Apply selected (3)]
```

- The effect list shows only in rows where an effect was found. Other rows have a quiet **+ Effect**
  button that opens it. **[owner]** On a phone the effect goes under the colour. **[owner]**
- The effect list holds **Ordinary**, the farm's effects and the AI's new one for this row.
- Filaments that already have a colour are in a group of their own, only when they are not marked and an
  effect was found. Their colour does not change. **[owner]**
- Filaments with no colour suggestion stay in their group at the end, with the effect if one was found.
  **[default]**
- A new effect is marked **New** and its name can be edited in that row only. Rows that keep the same
  name share one new effect. **[owner]**, the second sentence **[default]**
- Creating an effect needs `catalog.manage`; without it the entry is disabled, as for a new colour.

### Which rows are ticked

A row is ticked when everything it would set is certain. **[default]**

- A colour is certain when two signals agree, as today.
- An effect is certain when a word found it. It is not certain when only the AI named it, when words of
  two effects are in the name, when the AI named another effect, or when it is new.
- A row without a colour suggestion and with a certain effect is ticked: applying it sets the effect and
  leaves the filament without a colour name.

### What applying does

- A ticked row sets the colour and the effect it shows. **Ordinary** is stored as a person's choice. A
  row where nobody opened **+ Effect** leaves the filament not marked. **[default]**
- Rows are applied one by one. In a row the colour goes first; when it is refused, the effect is not set
  either, and the row stays in the dialog with its reason. **[default]**

### What the AI is asked

One request asks for both, in the same batches and the same 60 seconds. **[default]** To what the farm
sends today it adds the effects' names and other names, and the filaments that have a colour name but no
mark. For those it asks for the effect only. The rule that a finish does not change the colour stays.

A filament with a colour name where nothing was found stays not marked, so the next press asks about it
again. These requests must not cost the farm its colour suggestions: filaments without a colour name go
first, and when a request about the others fails or runs out of time, only its own answers are missing.
The dialog then says how many filaments the AI did not check for effects. **[default]**

The prompt says what is no effect: pastel, glossy, ordinary, and series names such as "Hyper".
**[owner]** An effect the farm does not have and the model did not mark as new is dropped, as for colours.

The text under *External services → AI* that says what is sent changes with it. A farm that already
picked a connection for colour suggestions is not asked again: the receiver is the same, the facts per
filament are the same, and only more of the farm's filaments are sent. **[default]**

## API

Named by capability. **[default]**

- `GET`, `POST /api/filament-effects`, `PATCH`, `DELETE /api/filament-effects/:id`: the list, each effect
  with its filaments. Reading it is open to signed-in people and to a kiosk, as named colours are.
  `?includeDeleted=true` adds the deleted ones, marked `deleted`, for the names in old rules.
- `PUT /api/filaments/:filamentId/effect` with `{ effectId }`, where null means ordinary.
- `effects` in the colour rules of orders, queue rows and the rule preview: null for any effect, or a
  list of effect ids and `ordinary`. An empty list is refused. A request may leave it out: a new rule then
  takes any effect, and a changed one keeps the effects it had for that colour of the part. So a client
  that knows nothing about effects, or a tab still on the old build, cannot turn "matte" into "any
  effect" by saving something else.
- `POST /api/filaments/colour-suggestions` and `POST /api/filaments/colour-links` keep their addresses
  and carry effects next to colours.

## Data

- A table of effects: name (null while it shows the built-in name), which of the twelve it is (null for
  one a person added), other names, and when it was deleted. The row of a deleted effect stays for its
  name; a name is unique among the others only.
- A table of marks: the filament id, and its effect or null for ordinary.
- A column for effects in both rule tables, null for any effect. Existing rows get null.
- The backup and the upgrade need nothing special: these are ordinary tables and one nullable column.

## Room left for later

- A transparent hex in Spoolman as a third signal for *Transparent*.
- Effects to tick in the filament list of a printer without spool tracking, next to its colours.
- Several effects per filament. The marks table would get more rows per filament; rules already hold a
  list.

## User documentation

In both languages, in the same pull request:

- `getting-started/spoolman.md`: the Effects section, and effects in the suggestions dialog.
- `getting-started/ai-connections.md`: what is sent.
- `daily-work/orders.md` and `daily-work/queues.md`: effects in a rule, the default and what *Ordinary*
  means.
- `daily-work/spools.md`: the effect next to a colour.
- Shots of the Filaments page, the dialog, the order form and the row dialog are retaken.

## What is left to the builder

- Exact texts in both languages, within the style guide.
- Table and column names, and the shape of the suggestion answer.
- The final prompt wording, checked on the fixture set of cat-toy filaments.
