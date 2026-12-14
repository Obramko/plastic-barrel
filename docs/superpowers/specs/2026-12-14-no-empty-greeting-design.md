# No greeting with nothing after it: design

Agreed with the owner on 2026-12-14. It changes the greeting of the notifications design
(`2026-11-13-notifications-design.md`, section 5.8).

## Why

All queue rows reached their targets on a Thursday morning. The farm then stood still for three
days. On Monday the first message of each person's shift was the greeting alone: "Good morning." with
nothing after it, because no visit was planned, nothing had gone to nobody and someone else had been on
site. The owner reported that message as the bug: a message with nothing in it should not be sent.

## Goals

- The farm sends no visit message that is only a greeting.
- When the farm stands still for days, it sends nothing at all.

## Non-goals

- No new notification that the queues ran out of work. **[owner]** The farm already tells the
  dispatcher about printers that were cleared and get nothing to print (notifications design 8). That
  message stays as it is.
- The farewell does not change. It already goes out only after some work at the location during the
  person's stretch (5.8, "The farewell"), so a farm that stands still sends none.

## The rule

- A greeting in the planned state is sent only when it carries something: the next visit, or the
  block "While nobody was here". **[owner]**
- "Good morning. Nothing happened while nobody was here." with no visit planned is also left unsent.
  **[owner]**
- An unsent greeting is not spent. The first visit message of the stretch that carries something
  greets instead, as if it were the first message of the stretch. **[owner]**
- The head of the greeting follows the local time at which its message goes out, not the time the
  stretch began: "Good afternoon" for a first message at 14:00 of a stretch that began at 08:00.
  **[owner]** The head stays as it was while that message lasts, also when an edit comes after 12:00
  or 18:00. **[default]**
- A greeting already sent whose block empties later, because a failure in it was closed and no visit
  is planned, is removed with its message. The greeting is then spent for the stretch, as any greeting
  taken away is (5.8). **[default]**

Example. Ann's shift begins at 08:00. The queues are done and no print runs, so nothing is sent. At
13:40 a person starts two prints by hand that end at 14:20, and the planned visit reaches Ann at 13:55:

```
Good afternoon. Nothing happened while nobody was here.
Visit at 14:20: Mittens, Socks
```

## Approaches

1. **Leave the message out in the feed** (chosen). The visit message feed of the server does not list
   a planned greeting with nothing in it. The chat never gets it, the record of sent messages has
   nothing in the stretch, so the existing rule passes the greeting on to the next visit message. One
   place, every channel at once.
2. Leave it out in each chat extension. The same check would live in the Telegram and the Google Chat
   extensions, and the server would still believe the greeting went out.
3. Send something useful in its place, such as a line on why the farm is quiet. The owner turned it
   down: nothing needs to be said.

## Left to the builder

- Where the head's time comes from: the send time of the message that holds the greeting, as the
  record of sent messages has it, or the current time while none holds it yet.
