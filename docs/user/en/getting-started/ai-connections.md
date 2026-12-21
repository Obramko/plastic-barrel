---
title: Connect an AI
description: How to give the farm a model at an AI provider, what it sends there and when, how to check the connection, and how to stop using it.
---

# Connect an AI

The manager can ask a language model at an AI provider for help. For now it asks in one place: colour
suggestions on the **Filaments** page, where the model reads filament names such as "Feather Olive" or
the same name in another language, which a colour word or a hex value cannot. At the end of this page
the farm has a connection to a model, and colour suggestions use it.

A farm can skip this page. Without an AI the manager suggests colours from the colour words in a
filament's name and from its hex value, and nothing leaves the farm.

## What is sent, and when

Nothing is sent until you pick a connection for a use. For colour suggestions, the farm sends the model
the following each time someone presses **Suggest colours**:

- the farm's colour names, their other names and hex values;
- the maker, name, material and colours of each filament without a colour name.

Filament comments, spools, orders and people are not sent. The free models of some providers (Kilo,
OpenRouter, Google Gemini) may use requests for training; the manager says so before you turn one on.

## 1. Add a connection

You need the `settings.manage` permission; admins have it.

1. Open **Farm settings**, then **External services**, then **AI**, and press **Add**.
2. Pick the provider. **Kilo** needs no key and no account: it is the quickest way to try. **Ollama**,
   **LM Studio** and **Your own address** ask for the address of an API that works like OpenAI's, such
   as a model running in your own network.
3. Fill in **Key** if the provider needs one. **Where to get a key** opens the provider's page for it.
   The farm stores the key encrypted and never shows it again.
4. Press **Load the model list** and pick a model in **Model**, or type one that is not listed. The
   field names the models already checked on colour suggestions.
5. Tick **Accepts images** if the model reads pictures. No use needs pictures yet.
6. **Name** is filled in from the model and the provider; change it if you like.
7. Press **Add and check**. The farm asks the model a short question, and the connection's card says
   **Works, 1.2 s** or why it did not answer.

**Check** on the card asks again at any time. When a model does not answer, the card says why:

- **no answer within the time limit**: the model took longer than a minute;
- **too many requests**: the provider limits how often you may ask; the farm does not ask again by
  itself, so try later or pick another model;
- **the provider refused the key or the model**: check the key, and whether your account may use the
  model;
- **the provider could not be reached**: check the address and whether the server reaches the internet;
- **an answer the farm cannot read**: the model answered something other than what was asked; try
  another model.

## 2. Pick it for colour suggestions

Under **What they are used for**, choose the connection in **Colour suggestions**. The farm shows what it
will send and to whom, with the training warning when it applies. Press **Turn on**.

![The AI section: a connection that works, and colour suggestions using it](../../screenshots/en/ai-connections.png)

![What the farm asks before it uses a connection for colour suggestions](../../screenshots/en/ai-turn-on.png)

To stop, choose **Not used**: colour suggestions go back to the built-in matcher.

## Remove a connection

**Remove** on the card makes the farm forget the connection and its key. A use that picked it stops
using AI.

## Next

[Give filaments colour names](spoolman.md#3-give-filaments-colour-names) with the AI's help, or
[set up the Telegram bot](telegram-bot.md).
