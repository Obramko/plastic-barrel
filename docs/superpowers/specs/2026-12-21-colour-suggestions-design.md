# Colour suggestions for Spoolman filaments: design

Agreed with the owner on 2026-12-21. **[owner]** marks the owner's decisions, **[default]** the calls
made while writing this down.

## Why

Orders and queue rows ask for colours by the farm's own names, such as "Black" or "Coyote". A Spoolman
filament counts as one of these named colours only after a person links it on *Filaments → Named
colours*, one filament at a time, with **Name it**. A Spoolman that holds a hundred filaments with
maker-specific names ("Whiskers Matte Black", "Tabby Halloween", "Laser Mouse Bottle 3kg") makes this
slow, and a filament nobody linked is one that orders by name never pick.

The owner wants the farm to suggest these links. A person presses a button, sees the suggestions and
confirms or corrects each one. Nothing changes without confirmation. The owner also wants a language
model to help where plain rules cannot, on a free or cheap model by default, and wants the farm to be
able to use its own model provider. Other farms will install plastic-barrel too, so every provider that
works today gets a ready preset. **[owner]**

## The experiment behind this design

Before the design, the real Spoolman data of the owner's farm went through several matchers with one
fixed prompt: 116 filaments, among them 15 of several colours, 4 silk and 2 transparent. Two palettes
were used. The first was the farm's own two named colours, with the owner's 20 links as the answer
key. The second was an 18-colour palette with hand-labelled answers: 90 certain, 26 with two acceptable
colours.

| Matcher | Own palette: links found | Wrong links | 18 colours: certain right | Wrong links | Time for 116 |
|---|---|---|---|---|---|
| Nearest hex only, ΔE2000 ≤ 10 | 20/20 | 0 | 64/90 | 1 | instant |
| Colour words + nearest hex, ΔE2000 ≤ 10 | 20/20 | 0 | 89/90 | 0 | instant |
| Claude Haiku, Sonnet, Opus | 20/20 | 0 | 90/90 | 0 | not measured |
| Solar Mini, free, no key (Kilo Gateway) | 20/20 | 1 | 89/90 | 2 | about 10 s |

The other free routes were dropped. Some answered "too many requests" on the first call: the anonymous
OVHcloud endpoints and the free OpenRouter models (Gemma, GLM). Some took several minutes (Nemotron).
Pollinations failed on real prompts, and a 1.7B model never returned valid JSON. The owner's rule: a
provider that rate-limits a test or needs more than a minute is no use. **[owner]**

What this shows:

- Plain rules do almost as well as a strong model once each named colour knows its words in other
  languages. They cost nothing, run offline and send nothing out of the farm.
- A model adds what rules cannot: names in another language than the farm's colours, maker names for
  colours ("Halloween", "Bottle"), and new colours.
- The one keyless free model that survived makes silly mistakes ("Carmine Red" → Black). That is
  acceptable only because a person confirms every hint.

The answer key for the 18-colour palette was labelled by Claude, which may favour the Claude models.
The raw data stays outside the repository because it names real products.

## Goals

- A button **Suggest colours** where people already link filaments by hand. **[owner]**
- One dialog that lists the suggestions; the person ticks, corrects and applies them. **[owner]**
- A built-in matcher works with no setup and no connection: words plus nearest hex. **[owner]**
- Named colours get **Other names** so the matcher knows a colour's words in other languages.
  **[owner]**
- An optional AI connection improves suggestions and proposes new colours. Only the AI proposes new
  colours. **[owner]**
- AI connections are general: several of them, each with a provider, a model and a key, and each use
  picks its connection. This spec builds one use, colour suggestions. **[owner]**
- Ready presets for every provider that works today, so a person picks a tile and pastes a key.
  **[owner]**
- Each use says what it sends out of the farm, and the person sees that before turning it on.
  **[owner]**

## Non-goals

- Finishes and effects (matte, silk, glow, marble, glitter) become a separate filament property in a
  separate spec. Here a colour is the hue only. See *Room left for later*. **[owner]**
- Rule R21 of M2a stays: a named colour holds filaments of one combination of colours only.
  **[owner]**
- No automatic linking, no background run, no notice when Spoolman gets a new filament. Suggestions
  appear only when a person presses the button. **[default]**
- Filaments that already have a colour name are not re-checked. **[default]**
- Spools get no colour of their own: a spool's colour comes from its filament, as today.
- No local model shipped with the farm. A farm that runs Ollama or LM Studio connects to it through a
  preset like any other provider.

## Anti-goals

- A link or a colour that no person saw and confirmed.
- A colour name a model invented getting into the farm by accident (see *Guarding against made-up
  colours*).
- Keys reaching the browser or the API's answers.
- Data leaving the farm before the owner chose a connection for that use.

## Named colours get other names

A named colour gets a list **Other names**, in the colour dialog under **Colour**. **[owner]**

- Only words that mean exactly this colour belong there: synonyms and translations. Neighbouring
  shades do not: "graphite" is not black, it is a colour of its own. **[owner]**
- The field's help text says so: "Only words that mean exactly this colour, such as the same word in
  another language. Add neighbouring shades as colours of their own."
- Examples: *Orange*: `помаранчевий, оранжевий`; *Black*: `чорний`; *Graphite*: `графіт`.
- Stored as a list of trimmed strings, compared without regard to case. An empty entry is dropped. A
  word that another named colour already has as a name or other name is refused, so a word always
  points at one colour. **[default]**
- The migration adds the column with an empty list for existing colours and describes it through
  `describeTable`. `docs/schema.md` is regenerated.
- When some named colours have no other names, the suggestion dialog shows a line: "Add other names to
  your colours for better suggestions", with a link to the colours. **[default]**

## The button

On *Filaments → Named colours*, the heading of **Filaments without a colour name** gets a button
**Suggest colours** on its right. **[owner]**

```
Filaments without a colour name (23)                     [Suggest colours]
```

- Shown to people with `filaments.map`, the same people who see **Name it**.
- Hidden when no filament lacks a colour name, and disabled while the farm has no Spoolman list.
- It suggests for all filaments in that table, that is every Spoolman filament without a colour name.

## The dialog

```
Suggested colours                                                       ×
AI is checking… 8 s
────────────────────────────────────────────────────────────────────────────
[✓]        ● Whiskers Black · PLA          → [Black          ▾]  word "black" · hex · AI
[✓]        ● Tabby Carmine Red · PLA       → [Red            ▾]  hex · AI
[ ]        ● Laser Mouse Bottle · PETG     → [Green          ▾]  AI   (hex says: Khaki)
[ ]        ● Tabby Coyote 3kg · PETG       → [NEW Coyote     ▾]  AI      #81613c  [rename]
[ ]        ● Whiskers Coyote · PETG        → [NEW Coyote     ▾]  AI
[ ]        ● Kitten Khaki · PETG           → [Khaki          ▾]  hex   (AI suggests new: Olive)
[ ]        ◐ Feather Red-Black · PLA       → [NEW Red and black (coaxial) ▾]  AI
────────────────────────────────────────────────────────────────────────────
No suggestion for 4 filaments; they stay in the table.
Add other names to your colours for better suggestions.
                                        [Cancel]   [Apply selected (2)]
```

- One row per filament with a suggestion. Its swatch is drawn as the spool label draws it, several
  colours included. The row shows the filament's label in its two-line form from the spool label
  setting (PR #91). **[default]**
- The colour list holds every named colour the filament may join under R21, plus **no colour**.
  **[owner]** Changing it ticks the row. **[default]**
- To the right, in muted text, are the signals behind the suggestion: the word that matched, "hex",
  "AI". Where signals disagree the row says what the other one thinks, as in "hex says: Khaki".
  **[owner]**
- A row is ticked when two independent signals agree, from word, hex and AI. Otherwise it is unticked.
  **[owner]**
- **New colours** are marked **NEW** and are never ticked by the farm. **[owner]** Each filament keeps
  one row; a new colour is an entry in that row's list, and the farm suggests it when no existing
  colour has a signal for the filament. Filaments the AI puts in the same new colour share it: it is
  created once, and renaming it in one row renames it in all of them. When an existing colour has a
  signal and the AI proposes a new one, the row suggests the existing colour and says "AI suggests new:
  Olive"; the new colour stays in the list. **[default]**
- Creating a colour needs `catalog.manage`. Without it, the NEW entries show disabled with "Only people
  who manage the catalog can add colours". **[default]**
- Filaments with no suggestion are counted at the bottom and stay in the table. **[owner]**
- **Apply selected** links the ticked filaments. For ticked rows with a new colour it first creates
  that colour once, with its name and hex, then links the filaments. The farm checks R21 and the name rules again at
  apply time. A row that fails stays in the dialog with its reason; the others apply. **[default]**
- The dialog opens at once with the built-in matcher's suggestions. When an AI connection serves
  colour suggestions, a line at the top says "AI is checking… N s". The AI's answer then updates the
  rows in place: new signals, new rows, changed ticks. Rows the person already changed keep the
  person's choice. **[owner]**, last point **[default]**

### When the AI fails

- One limit for the whole AI part: 60 seconds. **[owner]**
- On a timeout, a rate limit, an error or an answer that is not valid JSON, a warning line replaces the
  progress line: "AI did not answer (Kilo: too many requests). Suggestions come from the built-in
  matcher only." with **Try again**. The farm does not retry on its own. **[owner]**
- Closing the dialog drops the AI request.

## How suggestions are made

### Signals

For each filament without a colour name the farm collects up to three signals, each naming one
existing named colour:

- **Word.** A named colour's name or one of its other names appears in the filament's name as a whole
  word, without regard to case. A name of several words matches as a phrase. When several colours
  match, the one nearest the filament's hex wins, measured as for the hex signal; when that cannot be
  measured, there is no word signal. **[default]**
- **Hex.** The named colour nearest to the filament's hex by CIEDE2000 (`deltaE2000` in core), when
  that distance is 10 or less. A colour's distance is the smallest of the distances to its own hex and
  to the hex of each one-colour filament already linked to it, so a "Black" shown as `#000000` whose
  filaments are `#1a1a1a` still catches a third one at `#1c1c1c`. The experiment used the colour's own
  hex only; 10 gave no wrong links there, and 20 already gave several. A transparent filament
  (Spoolman hex with an alpha part) gives no hex signal. **[default]** The description of
  `named_colours.hex`, which says it plays no part in matching, changes to say suggestions use it.
- **AI.** The colour the connection named for this filament, when that colour exists on the farm (see
  below).

The suggestion is the colour with the most signals. On a tie the word wins over the AI, and the AI
over the hex, because a person wrote the words. **[default]**

### Several colours

A filament of several colours is one more candidate. **[owner]** It may only join a named colour whose
filaments have the same combination (R21, `combinationOf` in core). So its candidates are those colours
only. A word signal still needs the word in its name. A hex signal is given when a candidate exists,
since the combination already matched colour by colour. When no named colour has its combination,
only the AI can suggest something, and that is a new colour. Such a new colour gets no hex, whatever
hex the AI gave: its combination comes from the filaments linked to it. **[owner]**

### What the AI is asked

The farm sends one prompt per batch of at most 40 filaments, and at most 4 batches at a time. **[default]**
The prompt is fixed in code. It carries:

- the named colours: name, other names, hex;
- each filament: an opaque number used only in this request, maker, name, material, its hex or its
  colours and how they run, and whether it is transparent.

It asks for JSON only: for each number, either an existing colour by its exact name or a new colour
with a name in the language of the farm's colour names and a hex. It asks for no confidence: nothing
in the dialog would use it, and the experiment did not show it to be reliable. **[default]** The
prompt states the rules the experiment used. The colour is the hue; finishes such as matte, silk,
pastel, glitter or glow do not change it. A filament of several colours gets a colour only when one has
that combination, or a new one. A wrong colour is worse than none.

A change to the prompt is checked against a fixture set of cat-toy filaments in the tests. The plan
also reruns the owner's real data and compares with the table above. That data, the answer keys, the
experiment's prompt and its scripts are in `.local-data/notes/llm-colours/` of the owner's checkout,
outside the repository: `bin/run.py <label> openai <base> <model> [KEY_NAME]` runs one model, keys are
read from `keys.env` there (an OpenRouter key is set; Kilo needs none), and `bin/table.py` rebuilds
the table. Claude models ran through agent sessions, since there was no Anthropic key.

### Guarding against made-up colours

The model may answer with a colour the farm does not have and does not mark as new, such as "Чорна",
"Black" or "Deep black" where the farm has "Чорний". Such an answer is not a signal: the row shows only
the built-in matcher's signals, or the filament stays without a suggestion. No message is shown, since
there is nothing for a person to do. **[owner]**

New colours from the AI are grouped by name without regard to case. A new colour whose name equals an
existing colour's name or other name counts as that existing colour. **[default]**

## AI connections

### Where they live

*Farm settings → External services* gets a fifth section **AI**, after Spoolman, GitHub, Telegram and
Google. **[owner]**

```
External services
┌────────────┬────────────────────────────────────────────────────┐
│ Spoolman   │ AI connections                         [+ Add]      │
│ GitHub     │  ● Haiku (Anthropic)              checked 21 Dec    │
│ Telegram   │  ● Solar Mini (Kilo, no key)                         │
│ Google     │                                                      │
│ AI       ◀ │ What they are used for                               │
│            │  Colour suggestions  → [Haiku (Anthropic)        ▾]  │
└────────────┴────────────────────────────────────────────────────┘
```

Only `settings.manage` adds, changes and removes connections and picks them for uses, as for the other
external services. **[owner]**

### Adding a connection

**+ Add** opens a dialog with tiles, one per preset. **[owner]**

1. Pick a tile.
2. Paste the key, with a link "Where to get a key" to the provider's key page. The keyless preset asks
   for none.
3. Pick a model from the list the farm reads from the provider. Models the experiment checked carry
   "checked on colour suggestions". A field for a model name the list lacks is always there.
4. **Check** sends a tiny request and says "Works, 1.2 s" or the provider's error.

A connection's name defaults to "<model> (<provider>)" and can be changed.

### Kinds of connection

The farm speaks three protocols. **[default]**

| Kind | Calls | Key |
|---|---|---|
| OpenAI-compatible | `POST {base}/chat/completions`, models from `GET {base}/models` | bearer key, or none |
| Anthropic | the Messages API, models from its models list | `x-api-key` |
| Sign in with ChatGPT | the Responses API with the signed-in person's tokens | OAuth, refreshed by the farm |

### Presets

Every preset is a kind with its values filled in. The base addresses below are a starting list; the
plan checks each one against the provider's current documentation. **[owner]** asked for all live
options; the list itself is **[default]**.

| Preset | Kind | Base address | Notes |
|---|---|---|---|
| Kilo, no key | OpenAI-compatible | `https://ai-gateway.kilo.ai/api/v1` | free models only, about 200 requests an hour per address; checked: Solar Mini |
| OpenRouter | OpenAI-compatible | `https://openrouter.ai/api/v1` | free models are rate-limited upstream |
| Anthropic | Anthropic | `https://api.anthropic.com` | a Claude Max plan includes monthly API credits for a Console key; checked: Haiku |
| OpenAI | OpenAI-compatible | `https://api.openai.com/v1` | |
| Sign in with ChatGPT | Sign in with ChatGPT | none | Plus and Pro plans; see below |
| Google Gemini | OpenAI-compatible | `https://generativelanguage.googleapis.com/v1beta/openai` | free tier with an AI Studio key |
| DeepSeek | OpenAI-compatible | `https://api.deepseek.com/v1` | |
| Qwen (Alibaba Cloud) | OpenAI-compatible | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` | |
| GLM (Z.AI) | OpenAI-compatible | `https://api.z.ai/api/paas/v4` | |
| MiniMax | OpenAI-compatible | `https://api.minimax.io/v1` | |
| Kimi (Moonshot) | OpenAI-compatible | `https://api.moonshot.ai/v1` | |
| Groq | OpenAI-compatible | `https://api.groq.com/openai/v1` | |
| Mistral | OpenAI-compatible | `https://api.mistral.ai/v1` | |
| Ollama | OpenAI-compatible | `http://localhost:11434/v1` | address editable, no key |
| LM Studio | OpenAI-compatible | `http://localhost:1234/v1` | address editable, no key |
| Your own address | OpenAI-compatible | entered by the person | key optional |

Dropped after the research: a GitHub Copilot plan has no API for its credits, and GitHub Models was
retired on 30 July 2026. A Claude Pro or Max plan's own sign-in may not be used by other products; only
its API credits with a Console key may. **[owner]** accepted both.

**Sign in with ChatGPT.** OpenAI lets open-source and self-hosted apps use a Plus or Pro person's plan
through an OAuth sign-in with PKCE and a redirect to a local address. The plan finds out whether a farm
server on another machine than the browser can complete that sign-in. If it cannot, the preset stays
out until it can. The terms ask for the person's express consent before background use; pressing
**Suggest colours** is the person's own action, and the use's confirmation (below) names the plan.
**[default]**

### What a connection stores

- Name, kind, preset, base address, model, what it accepts (text, images) and when it was last
  checked. **[default]**
- The key, or the OAuth tokens, encrypted with the farm's secret key, as printer API keys and the
  Spoolman password are. No answer of the API ever carries them; the API says only whether a key is
  set. They go into the farm backup encrypted, as other secrets do. **[owner]**
- What a model accepts comes from the provider's model list where it says so. Where it does not, the
  person ticks **Accepts images**. A use that needs images can only pick a connection that accepts
  them. **[owner]**

### Uses

Under the connections, **What they are used for** lists every use the farm has. This spec adds one:
**Colour suggestions**. **[owner]**

- Each use defaults to **Not used**. For colour suggestions that means the built-in matcher only, and
  nothing leaves the farm. **[owner]**
- Picking a connection is the opt-in. Before it saves, the farm shows what the use sends and to whom:

```
Colour suggestions → [Solar Mini (Kilo, no key) ▾]

  Sent to Kilo each time someone presses "Suggest colours":
  • the farm's colour names, their other names and hex values;
  • the maker, name, material and colours of each filament without a colour name.
  Filament comments, spools, orders and people are not sent.
  ⚠ This provider's free models may use requests for training.
                                                  [Cancel]   [Turn on]
```

- A filament's comment is not sent. People write anything there, and it adds little for colour.
  **[owner]**
- The training warning shows for presets whose free tier allows that: Kilo, OpenRouter free models,
  and Gemini without billing. **[default]**
- Removing a connection a use picks sets that use back to **Not used**, after a confirmation that
  names the uses. **[default]**

## API

Named by capability, for any client. **[default]**

- `POST /api/filaments/colour-suggestions` with `{ ai: boolean }`, permission `filaments.map`. It
  suggests colours for every filament without a colour name and answers with the rows: filament id,
  suggested colour (existing id, or a new colour with name and hex and the filament ids in it), the
  signals with what each one named, and whether the row is ticked. With `ai: true` it waits for the
  connection, up to 60 s, and the answer also says whether the AI part answered and, if not, why. The
  web app sends both requests at once and shows the first answer while the second one runs.
- `POST /api/filaments/colour-links` applies a list of links and new colours in one request. Each item
  succeeds or fails on its own, with a reason (`mixed_combination`, `name_taken`, `forbidden`, …).
  Creating colours needs `catalog.manage`; linking needs `filaments.map`.
- Connections: list, create, change, remove, check, and the list of a provider's models. Use
  assignments: list and set. All `settings.manage`. Keys are write-only.
- `pnpm api:generate` updates the SDK.

## Where the code goes

- `core`: the matcher, the merging of signals, the batch prompt and the parsing of the answer with the
  guard against made-up colours, the list of uses and what each one sends. Pure code, with the model
  behind a port such as `TextModel.complete(prompt, { json: true, signal })`. **[default]**
- A new package `adapter-ai`: the three kinds of connection behind that port, the presets, model lists
  and the check. It never logs prompts, answers or keys. **[default]**
- `db`: the `other_names` column, tables for connections and use assignments, keys through the
  existing secrets encryption. **[default]**
- `api`: the routes above. `web`: the button, the dialog, the colour dialog's new field and the AI
  section. **[default]**

## Room left for later

The connection design must not block these. None of them is built here. **[owner]**

- Suggest links with confirmation, as colours do: a Spoolman filament to a slicer filament profile
  (what "Compatible only" relies on), a plate file name to catalog parts, and Spoolman clean-up such as
  duplicates, a missing material or one maker spelled three ways.
- Filament finishes and effects as their own property, with suggestions through the same dialog.
- Explain a printer error from the end of its `klippy.log` in plain words for an operator.
- A bed-clear check from a camera snapshot (spec 4.2.14). It can block a start, never trigger one, and
  needs a connection that accepts images.
- A draft order from free text, which a person confirms in the order form.
- Plain questions to the bot, such as "what is this printer printing?", within what the chats are for.

Already decided elsewhere, so not uses here: availability phrases need no model (spec 4.3.11), and
mid-print failure detection belongs to a dedicated vision model
(`docs/research/2026-11-07-print-failure-detection.md`).

## User documentation

- `docs/user/{en,uk}/getting-started/spoolman.md`, section "Give filaments colour names": the button,
  the dialog, other names. Shots retaken: the Filaments page and a new one of the dialog.
- A new page `docs/user/{en,uk}/getting-started/ai-connections.md`: adding a connection, the presets,
  what each use sends, the free tier caveats. A shot of the AI section.

## What is left to the builder

- Exact texts in both languages, within the style guide.
- How the dialog looks on a phone.
- The final prompt wording, checked on the fixture set.
- Table and column names, and the shape of the JSON in the API.
- How the app keeps a person's changes when the AI answer arrives.
