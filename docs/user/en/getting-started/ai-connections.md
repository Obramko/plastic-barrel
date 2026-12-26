---
title: Connect an AI
description: How to give the farm a model at an AI provider, what it sends there and when, how to check the connection, replace its key before it expires, rename it, and stop using it.
---

# Connect an AI

The manager can ask a language model at an AI provider for help. It asks in five places:

- **Colour suggestions** on the **Filaments** page: the model reads filament names such as "Feather
  Olive" or the same name in another language, which a colour word or a hex value cannot, and names
  effects such as matte.
- **Part suggestions** in **Link the file**: the model guesses which part an object is when the farm
  has not seen its name before.
- **Farm questions**: people ask the Telegram bot or **Help** in plain words, such as "what is free for
  PETG next?", and get a short answer from what the manager knows right now.
- **Documentation questions**: the same people ask how to do something and get an answer from these pages,
  with a link to the page.
- **Commands in the bot**: people tell the Telegram bot what to do, such as "pause Tiger", and the bot does it
  after they press a button (see [Tell the farm what to do](../daily-work/chat-bot.md#tell-the-farm-what-to-do)).

The AI never answers in Russian. The farm forbids it in every request and checks what comes back: an answer
in Russian is asked for once more, and if it is Russian again, the farm says that it does not know.

At the end of this page the farm has a connection to a model, and the uses you picked it for ask it.

A farm can skip this page. Without an AI the manager suggests colours and effects from the words in a
filament's name, and colours also from its hex value. It proposes the parts people linked before, **Help**
opens these pages, and nothing is sent to an AI provider.

## What is sent, and when

Nothing is sent until you pick a connection for a use. Each use has its own connection, so questions about
the farm can go to a model in your own network while the rest goes to a provider.

For **colour suggestions**, the farm sends the model the following each time someone presses **Suggest
colours and effects**:

- the farm's colour names, their other names and hex values;
- the farm's effects and their other names;
- the maker, name, material and colours of each filament without a colour name or an effect mark.

Filament comments, spools, orders and people are not sent.

For **part suggestions**, it sends the following each time someone presses **Ask AI** while linking a file:

- the names of the file's objects the farm does not know, and how many there are of each;
- the names of the farm's parts.

You decide about three more things, each with its own tick box:

- **The name of the file**. It helps when the exporter called every object `Model`.
- **The products each part belongs to**. They tell one "Body" from another.
- **Object names already linked to parts or marked as not a part**. They show the model how your farm
  names its parts.

The file itself, its picture, orders, printers and people are not sent. Names go as they are, so a file
named after a customer carries that name; untick **The name of the file** if yours do.

For **farm questions**, each time someone asks a question in the app or the bot:

- the question and up to three earlier ones with their answers;
- what the question needs of: printers and what they print, queues, orders, spools, the catalog and the
  prints of the last 7 days, with their names and file names;
- the login of the person who asks, so that "when do I come?" is answered about them;
- logins of the people in it, such as who started a print or set a clearing hold; for questions about
  people also when they are at the farm;
- notes on clearing holds, print blocks and repairs, and error messages of printers, as they are written;
- for a question asked at a printer or a print: Klipper's message, the farm's explanation of the stop with
  the printers that stopped at the same time, and the printer's recent log entries in the farm. The farm
  takes addresses, file names, keys and people's logins out of what the printer said;
- for a question asked at a print also: its plate, how it went and ended, the filament loaded, its rejected
  parts and spool changes; the slicer and its version, the profiles and the settings that shape it: nozzle,
  layers, walls, temperatures, speeds, flow, retraction, infill, fan, supports and brim.

The farm picks only the parts a question is about, and only what the person who asks may see in the app.
Customers, email addresses, passwords and keys, and comments of spools are not sent. Names of orders are sent
as you wrote them. Pictures and the end of the printer's own log are sent only if you allow them:

- **Also send the printer's log** adds up to 80 lines from the end of Klipper's log when someone asks about a
  printer that stopped, as long as the log still reaches back to that stop. The farm removes the printer's configuration, commands, addresses, file names and
  keys. Text that a macro wrote into the log may remain.
- **Allow photos in questions** lets people attach a photo, or a picture from the printer's camera that they
  have looked at first. People or the room may be in it. The farm removes the place and time from the file
  and keeps no copy.

Both are off until you tick them.

An answer can show the picture of a plate or a part. The AI reads only the plate's or the part's name and that
the farm has a picture of it; the picture itself stays at the farm. When someone asks to see a printer, the answer
shows what its camera sees. The AI reads only the printer's name and that its camera can be shown, never the picture.

For **documentation questions**, each time someone asks how to use the manager: the question and pages of
the documentation. While farm questions are off, up to three earlier questions with their answers go too.
Nothing else about the farm is sent.

For **commands in the bot**, each time someone writes a command:

- the message, a text forwarded with it, and up to three earlier messages with their answers if this connection
  got them;
- the names of printers, parts, products, plates, queues, orders, locations, colours, materials and
  filaments, and which of them are paused;
- in the **Smart** mode also what the model looks up: printers and what they print, queues, orders, spools, the
  catalog, the last prints, holds and repairs, with their notes and the logins of people in them;
- while both kinds of questions are off, every other message to the bot, to tell commands from the rest.

The farm's customers are not sent, but a forwarded text goes as it is written, with everything its author put
into it. The farm holds back only a text with a password link or an access token.

The free models of some providers (Kilo,
OpenRouter, Google Gemini) may use requests for training; the manager says so before you turn one on.

## 1. Add a connection

You need the `settings.manage` permission; admins have it.

1. Open **Farm settings**, then **External services**, then **AI**, and press **Add**.
2. Pick the provider. **Kilo** needs no key and no account: it is the quickest way to try. **Ollama**,
   **LM Studio** and **Your own address** ask for the address of an API that works like OpenAI's, such
   as a model running in your own network.
3. Fill in **Key** if the provider needs one. **Where to get a key** opens the provider's page for it.
   The farm stores the key encrypted and never shows it again.
4. Fill in **Key valid until** if the provider gave the key an end date when you created it. The farm
   reminds you before that day (see [When a key expires](#when-a-key-expires)). Leave it empty for a
   key that does not expire.
5. Press **Load the model list** and pick a model in **Model**, or type one that is not listed. The
   field names the models already checked on colour suggestions.
6. Tick **Accepts images** if the model reads pictures. Photos in questions need it.
7. **Name** is filled in from the model and the provider; change it if you like.
8. Press **Add and check**. The farm asks the model a short question, and the connection's card says
   **Works, 1.2 s** or why it did not answer.

**Check** on the card asks again at any time. When a model does not answer, the card says why:

- **no answer within the time limit**: the model took longer than a minute;
- **too many requests**: the provider limits how often you may ask; the farm does not ask again by
  itself, so try later or pick another model;
- **the provider rejected the key**: the key is wrong, expired or revoked; [replace it](#when-a-key-expires);
- **the provider refused the request**: check whether your account may use the model;
- **the provider could not be reached**: check the address and whether the server reaches the internet;
- **an answer the farm cannot read**: the model answered something other than what was asked; try
  another model.

## 2. Pick what it is used for

Under **What they are used for**, choose the connection for each use you want: **Colour suggestions**,
**Part suggestions**, **Farm questions**, **Documentation questions** or **Commands in the bot**. The farm shows what it will send
and to whom, with the training warning when it applies. For part suggestions, untick what you do not want to
send. Press **Turn on**.

![The AI section: two connections, one with a key that expires soon, and under them the uses, with the two checkboxes of Farm questions and the two modes of Commands in the bot](../../screenshots/en/ai-connections.png)

![What the farm asks before it uses a connection for colour suggestions](../../screenshots/en/ai-turn-on.png)

![What the farm asks before it uses a connection for part suggestions, with a tick box for each thing you may leave out](../../screenshots/en/ai-turn-on-parts.png)

Under **Farm questions**, once it is on, tick **Also send the printer's log** or **Allow photos in questions**
if you want them. Each works as soon as you tick it. Photos also need a connection with **Accepts images**.

**What is sent** under **Part suggestions** opens the same tick boxes later. To stop, choose **Not used**:
colour suggestions go back to the built-in matcher, and **Ask AI** disappears from **Link the file**. With
farm questions off, a question about the farm is told so. With documentation questions off, a question about
how to do something gets a link to these pages. With both off, **Help** opens the documentation and the bot
answers free text with its list of commands. With **Commands in the bot** off, the bot answers a command with
where to do it in the app.

### Choose how the bot understands commands

Under **Commands in the bot**, once it is on, pick the mode under **How commands are understood**:

- **Simple** does what the message names: "pause Tiger". After the request that sorts
  every message it takes one more, and a small model is enough.
- **Smart** looks around the farm first: "pause everything that prints PETG". It makes up to six requests with
  much longer texts, so it costs many times more. Use it only with a strong model. When you turn it on, the farm
  checks that the model can call tools; if it cannot, commands stay on **Simple**.

Claude Haiku 5.5 was checked on about ninety commands for **Simple**, and Claude Sonnet 5.6 for **Smart**. With
another model a note under the modes says that nobody has checked it.

In both modes the model only proposes. The farm finds the printer, the queue or the order in its own data,
asks when several fit, and does nothing before a person presses the button. The `commands.give` permission says
who may give commands.

## 3. Set the question limits

A question costs up to two requests to the model, and most providers charge for them. **Question limits**,
under the uses, keeps that in check:

- **Questions a person may ask in an hour**: 20 at first, in the bot and in Help together;
- **Questions the whole farm may ask in 24 hours**: 200 at first;
- **Smart commands the whole farm may give in 24 hours**: 50 at first. Over it, the farm reads commands the
  simple way and says so.

A command counts as a question too. Change the limits and press **Save the limits**. At a limit people read when they can ask again. A question the
model refused as off topic counts too. The counts start over when the server restarts.

The `questions.ask` permission says who may ask. The built-in roles have it, apart from the kiosk's; to take
it from a role, open **Access**. How to ask is in [Ask the farm](../daily-work/chat-bot.md#ask-the-farm)
and [Ask the AI about a printer](../daily-work/checks.md#ask-the-ai-about-a-printer).

## When a key expires

Many providers let you choose how long a key lives, and some keys never expire. The farm cannot ask a
provider when a key ends, so it goes by the date in **Key valid until**.

- The card shows the date: **Key valid until Mar 21, 2027**.
- A month before that day the line turns amber, **Key expires in 26 days**, and a notification comes.
  A week before, another one replaces it.
- Once a day the farm asks the model of each connection that a use picked a short question, the same
  as **Check**. When the provider rejects the key, the card says **Key does not work since Mar 14** in
  red, and a notification comes, whether or not a date was entered. A provider that is down or busy
  does not count: that usually passes by the next day.
- Colour and part suggestions tell the farm the same. A key rejected while someone asks for them is
  reported at once, and an answer shows that the key works.

The notifications go only to the people with `settings.manage`, in the app; chats never get them. They
name the connection and the uses that depend on it, and lead to the **AI** section.

To replace a key, create a new one on the provider's page and press **Replace key** on the card.
Paste the new key, fill in **Key valid until** if it has an end date, and press **Replace and check**.
The connection keeps its name, its model and the uses that picked it, and the farm checks the new key
at once. The notifications about the old key close.

![Replacing the key of a connection](../../screenshots/en/ai-replace-key.png)

## Rename a connection

**Rename** on the card gives the connection another name. Its model, its key and the uses that picked
it stay as they are. Two connections cannot have the same name.

## Remove a connection

**Remove** on the card makes the farm forget the connection and its key. A use that picked it stops
using AI.

## Next

[Give filaments colour names](spoolman.md#3-give-filaments-colour-names) or
[link a file to its parts](first-print.md#ask-an-ai-which-part-it-is) with the AI's help, or
[set up the Telegram bot](telegram-bot.md).
