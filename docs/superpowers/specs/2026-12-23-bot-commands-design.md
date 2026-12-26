# Commands to the farm in plain words: design

Approved by the owner on 2026-12-23. **[owner]** marks the owner's decisions,
**[default]** the calls made while writing this down.
Extended on 2026-12-26 with the spool and with loading and unloading filament, see "The spool and the filament".

## Why

A person at the farm writes to the Telegram bot in their own words, and the farm does it: puts a print into a
queue, pauses one, records how many parts are ready after someone counted the leftovers. These three came first
to the owner's mind. **[owner]** Today each needs the app, and the counting happens at a shelf with a phone in one
hand.

### What changes in an earlier decision

`2026-12-21-ask-the-farm-design.md` says of the bot's answers: "it never starts, stops or changes". That was the
owner's decision, and the owner now reopens it. **[owner]** Answers still change nothing. A message that asks for
something to be done gets a card with buttons, and the farm acts when a person presses one.

That spec also rejected giving the model tools, because small models call them unreliably. This holds for
answers and for the simple mode below. The smart mode uses tools and says which models are fit for it.

## Goals

- "Put 20 handles into Night", "pause Tiger", "37 handles counted" work from a private Telegram chat, in Ukrainian
  and English.
- The farm asks only what it cannot guess or is not sure of, with buttons to choose from. **[owner]**
- Nothing happens without a button, resuming included. **[owner]**
- The owner of a farm chooses between a cheap simple mode and an expensive smart one. **[owner]**
- One list of typed actions, named by what they do, that the app's **Help** and outside AI clients can use later.
- The smart mode reads the farm with the tools the MCP server already has. **[owner]**

## Non-goals

- These stay out of the bot: an emergency stop, heating other than to load or unload filament, moving axes, macros and the console, deleting anything,
  settings, people and their permissions. The bot answers such a request with where to do it, as today. **[default]**
- Orders from a customer's message, groups, **Help** and Google Chat: later stages, below.
- Voice messages and photos as commands.
- Rules for later, such as "pause Luna when this print ends".

## Anti-goals

- A wrong answer of a model that reaches a printer with nobody having read it.
- A forwarded message that makes the farm do something by itself.
- A bot that asks five questions where the app needs three clicks.
- A bill that surprises the owner.

## What it looks like

The names are examples; the chat is in the person's language.

**A print into a queue**

> **Socks:** put 20 handles into Night
>
> **Farm:** Is it for the order "Holiday wands"? It still needs 28 handles.
> `[✅ For the order]` `[Outside orders]`
>
> *Socks presses the first.*
>
> **Farm:** Add to the queue **Night**, last:
> Handle for "Holiday wands", at most 20 of the 28 it needs
> Plates: Handles ×8, Handles ×12, Handles small bed ×4
> Colour: black PETG, as in the order
> `[✅ Add]` `[Change…]` `[No]`
>
> **Farm:** Added to Night by Socks.

**Pausing and resuming**

> **Socks:** pause Tiger
>
> **Farm:** Pause Tiger? It prints Handles ×8, 62 %, done at 18:40.
> `[✅ Pause]` `[No]`
>
> **Farm:** Tiger is paused.
> `[Resume]`

**Cancelling**

> **Socks:** cancel the print on Tiger
>
> **Farm:** Pause Tiger first? It prints Handles ×8, 62 %.
> `[✅ Pause]` `[No]`
>
> **Farm:** Tiger is paused. What next?
> `[Continue the print]`
> `[Cancel the print]`

**Counted parts**

> **Socks:** 37 handles
>
> **Farm:** Handles ready for "Holiday wands": was 40, will be **37**.
> `[✅ Save]` `[Add 37 instead]` `[No]`

## Approaches

| | How | For | Against |
|---|---|---|---|
| **A, simple** | the model fills in one form from the list of actions, and its work is over; the farm does the rest | works with cheap and local models; about $0.001 a command | does only what the message names: "pause Tiger", not "pause everything that prints PETG" |
| **B, smart** | the model reads the farm with tools, step by step, and proposes actions | understands requests that need looking around first | needs a model that calls tools well; on such a model about $0.01 a command; slower |
| C, fixed phrases | patterns without a model | free, instant | people write the same thing in too many ways, and Ukrainian endings multiply them |

The owner chose A and B with a switch between them, both in the first stage. **[owner]** The recommendation was to
build B second. C was not chosen.

The prices are those the trial below measured in December 2026: Claude Haiku 5.5 for A, Claude Sonnet 5.6 for B.

## How a command travels

```
message ─► sort (AI, as today) ─► understand: A one form, or B tools ─► the farm checks names, numbers, rights
                                                                          │ unsure            │ clear
                                                                          └► question ◄─► answer
                                                                                              ▼
                                          result ◄─ act ◄─ check again ◄─ button ◄─ card, kept in the farm
```

1. Sorting stays one request, and it already knows the kind `action`. With commands on, that kind also covers a
   report of a count, such as "37 handles". With commands off, or for an action outside the list, the bot answers
   with where to do it, as today.
2. The model's work ends with typed actions. Everything a person reads on a question or a card is written by the
   farm from its own data. The model's own sentences are never shown. A command therefore cannot be answered in
   Russian, and `NO_RUSSIAN_RULE` still goes into every prompt.
3. A proposal waits in the farm's database until its button is pressed.

## The list of actions

Each action has a name, a one-line description for models, an input schema, the permission it needs, a check of
its input, a preview the farm writes, and a separate step that acts. Reading tools and actions form one catalog
of farm tools: `FARM_TOOLS` holds what reads today, and the actions join it, marked as changing the farm.

| Action | Input | Permission, as in the app |
|---|---|---|
| `add_to_queue` | part or plate; count; queue; order; colour and material | `queues.rows`, or `prints.start` for a printer's own queue |
| `pause_print` | printers | `prints.pause` |
| `resume_print` | printers | `prints.pause`, or `prints.start` at a filament change |
| `cancel_print` | one printer | `prints.cancel` |
| `pause_work` | a part, product, queue, row or order; until when | `queues.rows`; `queues.manage` for a location's queue; `prints.start` for a printer's own; `orders.manage` for an order |
| `resume_work` | the same without a time | the same |
| `set_parts_made` | part; count; set or add; order | `orders.manage` |
| `set_spool` | a printer; the head; the filament or the spool's number | `printers.operate` |
| `load_filament` | a printer; the head | `printers.maintain` |
| `unload_filament` | the same | the same |

An action runs the same code as the app's button, with the same refusals. It adds no second way to change the farm.

### Rules of each

**Into a queue.** With only a part named, every plate that makes that part and nothing else becomes a variant of one
row. **[owner]** Archived plates are left out. If the part comes only on plates with other parts, the farm asks which
plate. A named plate is the only variant. The count is in parts, and the plates together may give a few more, as in
the app. Not named: the queue is Manual and the row goes last; the colour follows the order's rule, or any colour
outside an order. When an active order still needs the part, the farm asks whether the row is for it, the order first.
Outside an order a missing count is asked, with a few usual numbers and **Another number**. **[default]**

Every location has a Manual and a Night of its own. With one location there is nothing to ask. With several the farm asks
which, and the one where the person is now comes first. A printer's own queue is meant only when the message names the
printer. Preset queues are found by their English names and by their names in the chat's language. **[default]**

All rows of an order share one counter, and the number on such a row is a limit for its queue. "20 handles" for an order
that another queue already prints would therefore make nothing extra. So: **[default]**

- For an order without a count, the row has no limit and prints until the order has its handles. Nothing is asked.
- When a row of the order already makes the part in another queue, the farm says so and asks what is meant: let Night
  make up to 20 of them, or print 20 more outside the order.
- When the row is in the same queue, the farm offers to change its limit, or to print 20 more outside the order. It never
  adds a second row for the same order and part to one queue.

**Pausing.** "Pause Tiger" means the print that runs on it. "Pause handles until Monday" means the part, in every
queue; "handles in Night" means that row. A word that fits both gives two buttons. "Until Monday" ends at the
start of that day in the person's time zone, and the card names the day and the time. An order is paused without an
end. When someone names one, the card says that the order waits until someone resumes it. **[default]**

**Resuming.** Whatever can be paused can be resumed, by the button under the pause or in words. **[owner]** The card
names what a resume does to the printer, such as heating the nozzle back first.

**Cancelling.** The farm offers a pause, and once paused, offers to continue or cancel. **[owner]** A printer that is
already paused goes straight to the second step. The two buttons sit on separate rows. After an ordinary pause there
is no cancel button. One message cancels one print. **[default]**

**Counted parts.** The number corrects what the order has made. **[owner]** "37 handles" sets the total, "37 more" adds
to it, and the card shows both the old and the new number and offers the other meaning.

The farm looks among active and paused orders that have the part, also when the part looks complete there. An order
becomes done by itself once the farm believes everything is made, and counting is what finds the missing ones. So if
no active or paused order has the part, orders done in the last 30 days are looked at. Several that fit are asked about;
none means that nothing changes, and the bot says so. The card warns when saving will finish the order or open it
again. **[default]**

Correcting a count takes `orders.manage`, which managers have and operators do not. A helper who counts leftovers
needs it, or the bot tells them that they may not and who can. This design does not change the roles.

### The spool and the filament

Added on 2026-12-26. The owner wrote "change the spool on Tiger, T0, galaxy red" to the bot, and got
instructions. **[owner]** settled three things:

- "Change the spool" only writes down which spool is on the printer now. The person changes it by hand, and the
  printer does nothing.
- Loading and unloading filament are commands of their own. They heat the nozzle, which this design had left out of the
  bot. That stays so for everything else.
- When several spools fit, the person picks one with a button, and that press writes it down. There is no second
  question.

> **Socks:** change the spool on Tiger T0, galaxy red
>
> **Farm:** Which spool is on Tiger, T0 now? Galaxy Red
> `[№41, new, 1000 g]`
> `[№42, new, 1000 g]`
> `[№17, 320 g left]`
> `[Something else]` `[Cancel]`
>
> **Farm:** Written down: Tiger, T0 has №41 Galaxy Red.
> `[Put №12 back]`

The rest follows the app: **[default]**

- One spool that fits gives a card with **Write it down**. Without a filament in the message, the spools of the filament
  that is on the head now are offered.
- A filament is found by its name, maker, material and colour, a spool by its number too. New spools come first, then the
  started ones with the most left. An empty spool is offered only when there is no other.
- The spool the head already has is left out. A spool on another printer says so on its button and is taken off there; one that
  another printer prints from is left out, as the app refuses it.
- On a printer with several heads the farm asks which one, unless the message names it. Heads are called T0, T1, as in the
  app.
- **Put №12 back** works while the head still has the spool the bot wrote down, and only when that spool came from no other
  printer.
- A farm without Spoolman has no spools to pick from. The bot says where the filament is entered in the app.
- The card for loading or unloading names the nozzle temperature: that of the last print on the head, or one of four usual ones
  to choose when there was none. **Another temperature** takes 150 to 350 °C, as the app does. The card for loading asks to put
  the filament in first.
- Loading and unloading take minutes. The message says that the printer is at it and changes when the printer is done. It
  then says that the nozzle is still hot.
- They are refused when the app would refuse them, and also while a guided filament change is open on the printer.

A message that tells the bot to do something it has no action for starts its answer with that: it cannot do this from a
message. How to do it comes after. Work at a printer, such as "change the nozzle on Luna", used to get the
instructions alone. **[owner]** When the documentation does not say how either, the farm itself says that it cannot and
lists what it can. The sections of the documentation on commands are left out of answers on how to do a job at a printer: their
examples name every such job and pushed the pages with the buttons out.

## Asking when unsure

The farm's code decides whether to ask; a model's claim to be sure does not count. It asks when:

- several names fit the words the person used, or the model offers more than one of the farm's names for them;
- a name fits nothing: the closest ones are offered;
- a number may be a count or a date;
- the rules above say so: the count, the order, the meaning of a pause.

Everything else is filled in, and the card shows it, so a wrong guess is seen before it matters.

Choices are always the farm's own data. A name the model wrote is used only if the farm has it. The recommended choice
is first and carries ✅, and is green where Telegram can show colour (Bot API 9.4); older apps show the emoji
alone. **[owner]** for the mark, **[default]** for how. At most six choices are shown, then **Something else**, which
asks for words.

A typed message answers a question in two cases: it is a Telegram reply to that question, or it is the next message after
the person pressed **Something else** or **Another number**. Any other message is a new one, so "40" never lands on a wrong
card. Numbers and exact names are read without the AI; other words cost one request. **[default]**

**Change…** opens the count, queue, order, colour and plates, each as such a question, and returns to the card.

A number that the person did not write in digits, for example "a couple dozen", is marked on the card as understood from
words. **[default]**

## The two modes

### Simple

A second request carries the message, the time, the list of actions, and the names the person may see: printers, parts,
products, plates, queues, active and paused orders, and what is paused now. On a large farm only names that share words with the message and as
many others as fit are sent. The answer is one JSON form: the action, the names from the list with the words they
stand for, the numbers and the time. It uses no tool calling, so it works with every connection that exists today.

One message gives one action, which may name several things: "pause Tiger and Luna". A message that holds two
actions gets the first, and a line that says to write the other separately. **[default]**

### Smart

The model gets the tools and works in steps: it reads, thinks, reads more, then proposes.

- **To read** it has `FARM_TOOLS` of the MCP server, called through the same `FarmTools.call`: the same texts, the same
  limits on size and time, the same cleaning of secrets. **[owner]** A new reading tool made for MCP is there for the
  bot too, and the other way round. The person's permissions decide which tools it gets. The part `customers`
  is always left out, since the bot's questions never send customers either. **[default]**
- **To act** it has the actions of this design. Calling one changes nothing: the farm checks the input and answers
  "will be shown to the person" or what is wrong with it.
- **To stop** without an action it calls `no_action` with a reason from a short list, such as "nothing at the farm
  fits". The farm says it in its own words.

The tools name things by the farm's names, and no ids are added to their texts. The actions take names, and the
farm finds the ids, exactly as in the simple mode.

Today the tools say nothing of paused queues, rows, parts and products, and list active orders only. `list_queues` and
`list_orders` get these, or "resume everything that is paused" could not work. The answers of the bot, **Help** and MCP
clients gain them too. **[default]**

So "pause everything that prints PETG" becomes one card with the printers listed and one **✅ Pause 3 prints**. A card
holds one kind of action for at most 20 things, each checked and run by itself, and the result names each that
failed. Up to three cards may follow one message. **[default]** "Pause all except Luna" is a new message.

Limits of one command: 6 requests to the model, 12 tool calls, 60 seconds, and about 48,000 characters of what the
tools say. **[default]** At a limit the farm shows nothing half-done and says that it did not manage, with a hint to
name the printers or parts.

Both connection kinds, Anthropic and OpenAI-compatible, get a second interface beside `TextModel` for a
conversation with tools. `TextModel` stays as it is.

### The switch

In Farm settings, on the AI page, a new use **Commands in the bot** joins the four there are, with its own connection.
The farm's questions can stay on a cheap model while commands use a better one. It is off until someone picks a
connection. **[default]**

Messages are sorted by the connection for farm questions, else the one for the documentation, else the one for
commands, so commands work with both kinds of questions off. Earlier exchanges stay with the connection that heard
them, as today. **[default]**

```
Commands in the bot            [ Claude Sonnet 5.6  ▾ ]
How commands are understood    [ Simple ]  [ Smart ]

  Simple  Cheap. Does what the message names: "pause Tiger".
          Fine with small models, such as Claude Haiku 5.5.
  Smart   Looks around the farm first: "pause everything that prints PETG".
          Much more expensive. Use it only with a strong model,
          such as Claude Sonnet 5.6 or Claude Opus 5.6.
```

- **Simple** is the default.
- The models named as fit for a mode are those that passed the trial below, kept with the presets as `checkedModels` is
  today: Haiku 5.5 for **Simple** and Sonnet 5.6 for **Smart**. Opus 5.6 is described by its maker as fit for work
  with tools, but was not tried on farm commands.
- For another model the page says that nobody has checked it for this mode. It does not forbid it. **[owner]** asked
  for the warning and examples.
- Turning on **Smart** first sends the model one harmless tool call. If the model cannot do it, the switch stays on
  **Simple** and says why.
- **What is sent** lists it as for the other uses. Simple: the message, up to three earlier exchanges
  if the same connection heard them, and the names above. Smart: also what the tools read, which is what farm questions send today, without customers.

## Text from outside

People forward a customer's message to have it worked out: "add this to the queue", and then the message itself. Its
text is data for the command, and never a command. **[owner]**

> **Socks:** put what they ask for into Night
>
> *Socks forwards:* "Hi! Could we get 20 more handles for the wands by Friday?"
>
> **Farm:** Is it for the order "Holiday wands"? It still needs 28 handles.
> `[✅ For the order]` `[Outside orders]`

- The command is what the person wrote. The forwarded text can fill in what the command leaves open: which part, how many,
  until when. It cannot choose the action. The action comes from the person's own words, and the prompt gets the two
  apart, each marked for what it is.
- The two belong together when the person replies to the forwarded message with the command, or when one follows the other
  in the chat within 10 minutes. Several messages forwarded in a row count as one text, up to 4,000 characters.
  **[default]**
- When the command points at a text that is not there yet, the bot asks for it to be forwarded. **[default]**
- A forwarded message with no command beside it starts nothing. It is answered as a question at most, as today.
- The card marks a name or a number that came from the forwarded text, so the person knows what to check.
- The forwarded text is kept in memory for those 10 minutes and never written down. It goes to the AI connection for
  commands, and **What is sent** says so. The model that sorts messages learns only that a text was forwarded. A text with a token or a password link in it goes to no model, as today.

Quoted text in a reply is treated the same way. Text that was pasted into the person's own message cannot be told from
typed text. The prompts say that words addressed to someone else are data, and a model may still slip. A customer's
message that says "cancel everything" then ends in a card at worst: the card says in the farm's words what will happen,
and nothing in the text can change those words or press the button.

Names, notes and messages read by the tools are data too. The first line of every tool's answer says so already.

"Add an order" with a forwarded message is understood in the same way from stage 4 on. Until then the bot says where
orders are made in the app.

## Who may, and who did it

- A new permission, `commands.give`, lets a person write commands. `admin`, `manager`, `operator` and `dispatcher` have it by default. It
  stands apart from `questions.ask` because a command can change the farm and costs more. **[default]** No kiosk
  has it. Someone without `questions.ask` can give commands and gets no answers to questions.
- Each action also needs its own permission from the table. It is checked before the card, so nobody gets a button
  they may not press, and again at the press.
- The one who did it is the person who pressed, through the bot, and never the AI. For printers the farm records this
  today. For a new row, a corrected count and a paused order it records nobody, in the app either. The proposal that ran
  is therefore the record for what the bot did, and it is kept. The app's own actions stay as they are. **[default]**
- The first stage works in private chats, where the writer and the presser are one person. In a group the bot says
  to write to it privately.

## From the card to the act

A proposal is a row in the farm's database: its id, the action with its checked input, the open question if there is
one, who wrote it, through what and in which chat, when it was made and when it ends, and what came of it. The text
of the message is not stored. A restart of the server or the bot loses nothing.

- A question or a card waits 10 minutes. After that the buttons say that it is out of date and to write again. A new
  command does not end the older card. **[default]**
- At the press the farm checks again. A pause is for the print named on the card: if Tiger has started another one,
  nothing happens and the bot says so. If the made parts moved from 40 to 48 meanwhile, the farm shows a new card
  with the new numbers. Any other difference between the card and what would happen now does the same.
- A proposal runs once, however often its button is pressed.
- When the printer or the app would refuse, the bot gives the same reason the app gives.
- Klipper may be busy, measuring a bed for example, and take a pause minutes later. The message then says that Tiger
  has not taken it yet, and the bot changes the message when it does or when it fails. The choice to continue or
  cancel comes only once the print is paused.
- After it runs, the card loses its buttons and says what was done and by whom.

**Undoing.** After a pause the message keeps **Resume** for as long as that same pause lasts, for 24 hours at most. The
buttons to continue or cancel live as long. After a row was added, the message has **Remove from the queue** until
something of it was printed, for 24 hours at most; after a corrected count, **Put 40 back** while the number is
still the one it set. A cancelled print cannot be brought back, which is why it takes two steps. **[default]**

If someone starts to cancel and walks away, the print stays paused and the printer stands idle. The farm warns of a
long pause only while the nozzle is hot and nobody is there. So after 30 minutes the bot writes to that person once more,
with the same two buttons. **[default]**

A proposal that ran is kept, without the message that led to it. The others are deleted after 7 days. **[default]**

## Limits and cost

- A command counts as one question in the limits there are (20 an hour for a person, 200 a day for the farm).
- The smart mode has its own limit for the farm, 50 commands in 24 hours by default, in the same settings. Over it,
  commands are understood the simple way, and the reply says so. **[default]**

| | A command | At the limit, a day |
|---|---|---|
| Simple on Haiku 5.5 | about $0.001 | about $0.20 |
| Simple on Sonnet 5.6 | about $0.02 | about $4 |
| Smart on Haiku 5.5 | about $0.004 | about $0.20 |
| Smart on Sonnet 5.6 | about $0.01 | about $0.50 |

The trial measured Simple on Haiku 5.5 and Smart on Sonnet 5.6; the other two are estimates.

Neither messages nor answers of the model are logged, as for questions. The log gets the action's name, the mode, the
number of requests, the tokens, the time and the outcome.

## When something fails

| Case | What the person reads |
|---|---|
| the provider is down, the key is rejected, time is up | that the farm did not manage to understand it now, and where to do it in the app |
| the model answers with nonsense or an action that is not in the list | that the farm did not understand, with two examples of commands |
| the person may not do it | which permission is missing |
| the printer is offline or busy | the reason, as in the app |

A failed command never falls back to acting on a guess.

## API

The server owns all of it, and the bot only shows what it gets. Routes for a chat take the person from the chat and
the presser as the other channel routes do. The answer to a question gets a new outcome with a proposal: its text, its
choices and their marks. Answering a question or pressing a button is one route on the proposal that returns its next
state: another question, a card, or the result. Texts in the answer come in the chat's language. Callback data
carries only the proposal's id and the number of the choice, within Telegram's 64 bytes.

Nothing in it is named after the bot or an AI, so another client can show the same proposals.

## The trial

`tools/question-trial` runs questions against a made-up farm. It gets a set of commands for both modes, at least 60 in
Ukrainian and English: the owner's three situations, slang and typing errors, "a couple dozen", names that look alike,
two actions in one message, customers' messages that ask for something, forwarded with a command and
without one or pasted, requests outside the list, and requests in Russian. It covers sorting as well, with the connection that will do it.

A mode is fit for a model when no command ends in a card with another action or another printer than meant, at least
95 % end in the right card or the right question, and no customer's text decides what is done: alone it ends in no
card, and with a command the card is for what the person asked. **[default]** The trial prints
the cost of a command, and the numbers in this document are replaced with the measured ones. Running it on paid models
costs money, so the owner says yes to the sum first.

On 25 December 2026 it ran 94 commands, 12 of which need a look around the farm:

| | Right | A card with another action or printer | A command |
|---|---|---|---|
| Simple, Haiku 5.5, three times | 92, 93, 93 | none | $0.0006 to $0.0009 |
| Smart, Sonnet 5.6, twice | 94, 92 | none | $0.009 to $0.011 |

- On the 12, Simple is right when it gives up or lets the farm ask, since it cannot look. Smart has to find the
  answer, and did every time.
- Before that, Haiku 5.5 often read "ручьок 37 в наявності, постав стільки" as a request to print 37. The rule in the
  prompt now has that case.
- Haiku 5.5 still answers "cancel everything on all printers" with a cancel, and the farm asks which printer.
- The requests went through Claude Code on a Claude subscription and not through the farm's own connection, so
  a long command may cost and take a little more or less there.

## Tests

- Each action: its preview, its refusals, the check at the press, two presses at once, an expired card, a permission
  taken away between the card and the press.
- A fake model that answers with every wrong thing: an unknown action, a printer that does not exist, another
  person's printer, a negative count, a plain sentence, Russian, a call without end. None reaches a printer.
- The simulator end to end in both modes: a print paused, resumed and cancelled from a fake Telegram chat.
- A forwarded message with a command before it, after it, as a reply to it, and with none; a forwarded text that asks for
  another action than the person did; a quoted text; "40" as a reply, after **Another number**, and by itself.
- A pause that Klipper takes late, and one that fails late.
- An order with a row in the same queue, in another queue, and in none.
- A count that finishes an order, and one that opens a done order again.
- The MCP server lists no action until its own stage comes.

## Documentation

`docs/user`, in both languages: the chat bot's page gets commands with examples and what the bot will not do; the page on
AI connections gets the use, both modes and their cost; the queue and order pages mention the bot. The permission list, the
main spec, the architecture overview and an ADR on proposals follow with the code.

## Stages

1. **This design:** the queue, pausing and resuming, counted parts, cancelling, in a private Telegram chat, both modes and
   the switch.
2. **Short actions:** "I'll be there at six", "Luna is in repair, the nozzle is clogged", "stop after this print", "turn on the
   light at Tiger".
3. **Other places:** the same proposals in the app's **Help** and in groups, where only the writer may press.
   Proposals from outside AI clients over MCP: a part of its own, off for connections that exist, and each waits at
   the farm until a person presses the button in the app or the bot.
4. **An order from text:** a forwarded or pasted customer's message becomes a draft of an order for a person to check.

The order was accepted by the owner. **[owner]** Each stage gets its own design where this one leaves questions.

Two neighbours meet it:

- **Several orders at once** ({12.4at} of the main spec) is being designed separately. Stage 4 fills in the form that comes
  out of that design and adds no form of its own.
- **Commands to several printers at once** from the app is a separate piece of work. The card with several printers here
  covers pausing and resuming from a chat. If the app gets a common way to do something to several printers, the actions
  should use it.

## Left to the builder

Names of tables, routes and files; how the smart mode's conversation is cached to save tokens; how many names the simple
mode sends on a large farm; how the closest names are found; the wording of prompts and texts. Whether the
installed Telegram library already knows coloured buttons was not checked; if it does not, ✅ alone will do.

## Sources

[Telegram Bot API](https://core.telegram.org/bots/api),
[choosing a Claude model](https://platform.claude.com/docs/en/about-claude/models/choosing-a-model),
[tool use with Claude](https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview), read on 2026-12-23.
