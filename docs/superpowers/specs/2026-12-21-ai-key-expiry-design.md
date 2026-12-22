# AI key expiry: reminders and a notice when a key stops working

Date: 2026-12-21. Builds on the AI connections of the
[colour suggestions spec](2026-12-21-colour-suggestions-design.md#ai-connections).

Marks: **[owner]** the owner decided it in the grilling; **[default]** the builder's call.

## Why

API keys at AI providers have a lifetime. On many providers the owner picks it when creating the key
(30 or 90 days, a year), and the farm cannot read it back: most providers do not report a key's expiry
through their API. A key can also be revoked early. When a key stops working, the uses that picked its
connection (colour suggestions today) stop working too, and nobody finds out until someone presses the
button.

The farm should say ahead of time that a key is about to expire, and say plainly when a key no longer
works.

## Goals

- An optional **Key valid until** date on a connection that has a key, typed in from the provider's
  page when the key is added or replaced. **[owner]**
- A reminder a month before that date and another a week before. **[owner]**
- A daily check of the keys that a use relies on, and a notice when the provider rejects the key.
  **[owner]**
- **Replace key** on the connection's card: a new key and a new date, and the connection keeps its
  name, model and the uses that picked it. **[owner]**
- The card shows the date, and turns amber and red when the person has to act. **[owner]**

## Non-goals

- No date read from the provider. Most providers do not report it; a provider that does can fill the
  field later. **[default]**
- No setting for how many days ahead to remind. **[owner]**
- No reminder for connections without a key (Kilo, Ollama, LM Studio, an address without a key): they
  have no date field at all. **[owner]**
- No daily check of a connection no use picked: the farm sends nothing out for it. **[owner]**

## Anti-goals

- An admin notice in a chat. These notices stay in the app, for the people who manage farm settings
  (see [Chats are for running the farm](../../history/lessons/chats-are-for-running-the-farm.md)).
  **[owner]**
- A notice for a passing failure: a provider that is down, a rate limit or a time-out is not a dead
  key. **[owner]**
- A new notification channel or banner. The reminders are ordinary notifications, raised the way
  `catalog_rate_limited` and `sent_to_repair` are. **[default]**

## The connection

Two columns on `ai_connections` (migration `0157`): **[default]**

- `key_valid_until date`, null when nobody entered a date or the connection has no key. A date, not a
  time: the reminder is about days, and providers show the date.
- `key_rejected_at timestamptz`, when a check first found the key rejected since the last check that
  worked; null while the key works or was never checked. A check that works clears it; replacing the
  key clears it.

`checked_at` keeps its meaning: the last check that got an answer.

The API's connection gains `keyValidUntil` (`YYYY-MM-DD` or null) and `keyRejectedAt` (ISO time or
null). Creating a connection and changing one accept `keyValidUntil`. A change that sets a new key
without `keyValidUntil` clears the date, since the date belonged to the old key. **[default]** Removing
the key clears both columns.

## Replace key

The card gets **Replace key** next to **Check** and **Remove**, for a connection whose preset takes a
key. **[owner]** It opens a small dialog:

```
Replace key: Haiku (Anthropic)
  Key              [••••••••••••••••••        ]   Where to get a key ↗
  Key valid until  [21.03.2027]  (optional)
                   Leave empty for a key that does not expire.
                                          [Cancel] [Replace and check]
```

**Replace and check** saves the key and the date and runs the same check as **Check**. **[owner]** The
connection's name, model and uses stay.

The **Add** dialog gets the same optional **Key valid until** field under **Key**. **[owner]**

## The card

The card's status line gains the key's state: **[owner]**

```
● Haiku (Anthropic)       Haiku at Anthropic, checked 14 Dec · key valid until 21 Mar 2027
● Haiku (Anthropic)       ... · key expires in 26 days                       (amber)
● Haiku (Anthropic)       ... · key does not work since 14 Mar               (red)
```

- No date: nothing about the key, as today.
- A date more than 30 days away: "key valid until …" in the muted text of the line.
- 30 days or fewer: amber, "key expires in N days", "key expires tomorrow", "key expires today", or
  "key expired on …" once the date has passed.
- A rejected key: red, "key does not work since …", whatever the date says.

## Notifications

Two new kinds, about the farm (`printerId` null), raised with `farm.announce`: **[default]**

- `ai_key_expiring`: a key's date is near.
- `ai_key_rejected`: the provider rejected a key.

Both carry the connection's id in `reason`, its name in `printerName` (as `printers_unreachable`
carries a location's name), and in `detail` the date (`YYYY-MM-DD`; for `ai_key_rejected` the day the
check first failed) followed by a space and the uses that pick the connection, joined by commas, such as
`2027-03-21 colour_suggestions`. **[default]** The uses are read when it is raised, so the line still
says what was affected after the connection changed.

### Who gets them

Only the people with `settings.manage`, and only in the app: **[owner]**

- the route puts both kinds on the `log` shelf (`LOG_KINDS`), so no chat sends them, private or group;
- `recipientIds` are the people with `settings.manage` and `notifications.view`, read by
  `settingsManagers` in the server's `recipients.ts`, as `managers` names the people of
  `printers.manage`.

### What they say

In the app, the subject is the connection's name and the line says: **[owner]**

- `ai_key_expiring`: "The key expires on 21 Mar 2027. Colour suggestions use it." Once the date has
  passed: "The key expired on 21 Mar 2027. …"
- `ai_key_rejected`: "The key does not work since 14 Mar. Colour suggestions do not work."

A use the web app does not know is left out of the sentence. The line links to *Farm settings →
External services → AI*. **[owner]**

### When they open and close

A pass over the connections runs every hour and once at start. It looks only at connections with a key.
**[default]**

Expiry, for a connection with a date, whether or not a use picked it: **[owner]**

- 30 days or fewer before the date, and no `ai_key_expiring` about it is open: raise one.
- 7 days or fewer before the date, and the open one was raised earlier than 7 days before the date:
  close it (`reminded_again`) and raise a new one, so it shows as new. **[owner]**
- A date entered already within a week raises a single reminder, the week one.
- The notice stays open after the date has passed; it does not repeat.

The daily check, for a connection with a key that at least one use picked: **[owner]**

- At most once every 24 hours per connection, counted from the last check of any kind, manual or daily.
  The time of the last daily attempt is kept in memory, so a restart may check again sooner. **[default]**
- It asks the model the same one-word question as **Check**, a few tokens.
- The provider answers 401 or 403: the key is rejected. `key_rejected_at` is set if it was null, and an
  `ai_key_rejected` is raised unless one about the connection is open. **[owner]**
- Any other failure (time-out, rate limit, unreachable, an unreadable answer, another refusal) changes
  nothing and raises nothing. **[owner]**
- An answer: `checked_at` is set, `key_rejected_at` cleared, and an open `ai_key_rejected` closes
  (`key_works`).

**Check** on the card records its result the same way, so a manual check that finds the key rejected
raises the notice too, and one that works closes it. **[default]**

Colour suggestions record how the key fared too: a request the provider answers counts as a check that
worked, and a rejected key is recorded and told of at once. No second request is made for it, and other
failures change nothing. **[default]**

Other closings: **[default]**

- Replacing the key or changing the date closes both kinds about the connection (`key_replaced`). The
  pass then raises a new reminder if the new date is near.
- Removing the key or the connection closes both (`connection_removed`).
- An `ai_key_rejected` raised while an `ai_key_expiring` is open closes the reminder (`key_rejected`):
  one notice about one key.

### Telling a rejected key apart

Today a 401, a 403 and a 400 all give the failure `refused`, shown as "the provider refused the key or
the model". A new failure `key_rejected` takes 401 and 403; `refused` keeps the rest, such as a model
the account may not use. **[default]** The card's failure text splits in two: "the provider rejected
the key" and "the provider refused the request". A provider that answers a bad key with another status
(some answer 400) is not caught by the daily check; its check still says why it failed.

## Documentation

`docs/user/*/getting-started/ai-connections.md` gets a section **When a key expires**: the date field,
the reminders a month and a week ahead, the daily check and **Replace key**. The screenshot
`ai-connections` is retaken with a date on the connection. **[default]**

## Left to the builder

- The exact copy of the card's lines and the dialog, within the style guide and the catalog's terms.
- Where the hourly pass lives in the server, following `NowRepeats`.
