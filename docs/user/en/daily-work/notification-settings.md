---
title: Choose what reaches your chats
description: The notification settings page: your chats, what reaches them and with what sound, single kinds, quiet hours, and for an admin the group chats, the defaults for people and the farm's timings.
---

# Choose what reaches your chats

The app shows every notification. Your Telegram or Google Chat gets the ones you choose, with a sound or
silently. At the end of this page you can choose them for yourself, and an admin can choose them for a
group chat and for everyone who has not changed anything.

Open **Notification settings** from the gear on the **Notifications** page or from **Your account**. The
list on the left has two parts: **Mine** for everyone, and **Farm** for admins.

![Notification settings with the sections on the left and What and when open: the shelf table with a Telegram column](../../screenshots/en/notification-settings.png)

## My channels

Link a chat here, see the chats you have linked and turn notifications to one of them off.
[Set up the Telegram bot](../getting-started/telegram-bot.md#4-link-your-chat) and
[Set up Google](../getting-started/google.md) show each step.

## What and when

Notifications come in three shelves:

- **Now**: someone is needed now. A print stopped, filament ran out, a printer needs a check.
- **Visit**: waits for the next visit. A print finished and its plate needs clearing.
- **Dispatcher**: starts and orders. A print did not start, an order lacks details. This shelf is for
  the people who start prints and take orders.

The table has a row per shelf and a column per channel the farm has a bot for. Each cell is **With
sound**, **Silent** or **Off**. Under a cell, **From the farm** means you have not changed it and get the
farm's default. A cell you changed says what the farm's value is, for example "Changed · the farm's:
off", and **Use the farm's** takes it back. Press **Save my settings** when you are done.

For example, a worker who wants every finished print in Telegram, without waking the house, sets
**Visit** to **Silent** in the Telegram column.

On a phone each shelf is a card with one field per channel.

![What and when on a phone: a card per shelf with a field for Telegram](../../screenshots/en/notification-settings-phone.png)

### Single kinds

**Single kinds** opens the same table with every kind of notification, grouped by its shelf. A kind on
**As the shelf** follows its shelf's row. Set it to anything else to treat that one kind differently:
"Print paused" **Silent** in Telegram, while the rest of **Now** rings. A kind beats its shelf, and the
farm's single kinds apply to you until you set the same kind yourself.

![The Single kinds fold open, with Print paused set to Silent in Telegram](../../screenshots/en/notification-single-kinds.png)

### Below the table

- **Wake me when a print stops at night**: while nobody is on shift, a paused, failed or lost print waits
  for the morning. Turned on, it comes to your chats at once, with a sound.
- The grouping window, what happens to messages already sent, the delay of the message about the next
  visit and when the chat asks about your shift end. Each follows the farm until you change it.
- **Quiet hours** and **Do not disturb**, as
  [Set up the Telegram bot](../getting-started/telegram-bot.md#quiet-hours) describes.

## Groups

Admins only. Every linked group chat is here, one under another. A group has its own table with one
column, since a group lives in one channel, and its own single kinds. Groups do not follow the defaults
for people: a new group gets **Now** with sound and nothing else. Press **Save** under the group.

For example, the "Night shift" group in Telegram gets **Now** with sound and **Visit** silently, so the
night's finished prints are there in the morning.

**Day thread and replies** opens the rest of the group's settings: the day thread, what its first message
shows, the replies and whom a danger reply mentions
([Work from the chat bot](chat-bot.md#the-day-thread-in-a-telegram-group)).

![The Groups section with the Night shift group: its table, Single kinds and Day thread and replies](../../screenshots/en/notification-groups.png)

## Defaults for people

Admins only. The same table and single kinds, for everyone who has not changed a cell. A change here
reaches every person's **From the farm** cells at once, and leaves the cells people changed alone.

## General

Admins only. When the farm reports a printer offline, the grouping window, what happens to messages
already sent, how long the delivery log is kept, when the chat asks about the shift end, the visit call
timings and when dispatchers hear of free printers. These were on **Farm settings**, **General** before.

Connecting a bot stays in **Farm settings**, **External services**.
