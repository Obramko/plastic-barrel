---
title: Choose what reaches your chats
description: "The notification settings page: push on your devices, your chats, what reaches them and with what sound, single kinds, quiet hours with the evening and morning reports, and for an admin the group chats, the defaults for people and the farm's timings."
---

# Choose what reaches your chats

The app shows every notification. Your Telegram, Google Chat or the phone with the installed app gets the
ones you choose, with a sound or silently. At the end of this page you can choose them for yourself, and an admin can choose them for a
group chat and for everyone who has not changed anything.

Open **Notification settings** from the gear on the **Notifications** page or from **Your account**. The
list on the left has two parts: **Mine** for everyone, and **Farm** for admins.

![Notification settings with the sections on the left and What and when open: the shelf table with a Telegram column](../../screenshots/en/notification-settings.png)

## My channels

### Push notifications

The app can show the farm's notifications on a phone or a computer while it is closed. No bot is needed.

1. Open the farm on the device by its HTTPS address. On an iPhone or iPad, first add the app to the Home
   Screen (**Share**, then **Add to Home Screen**) and open it from there: Apple allows push only in an
   installed app.
2. Under **Push notifications**, press **Turn on push on this device** and allow notifications when the
   browser asks.
3. The device shows "Notifications are on for this device."

![Push notifications under My channels: this phone and a laptop, each with Remove](../../screenshots/en/push-devices.png)

Do the same on every device you want notifications on. **Your devices** lists them all, and **Remove**
turns push off on one of them.

For example, a print on Mittens pauses because the filament ran out. Your phone shows "Mittens" and
"Print paused: filament ran out", and a tap opens Mittens in the app. Once someone replaces the spool and
the print goes on, the notification leaves the phone. One you read in the app leaves your other devices too.
An iPhone or iPad keeps such notifications until you open the app there.

Push follows your choices under **What and when**, your quiet hours and your shifts, as a chat does. It
also says **Time to go** when the farm calls you to a visit, without a sound when the visit is only about
paused prints that already rang for you. Questions, planned visits and the evening and
morning reports come only to chats.

- Without HTTPS browsers do not allow push. The page then says so and links to the farm's public address,
  if an admin has set one ([Public address](../running-the-server/docker-compose.md#public-address)).
- Signing out turns push off on that device. Turn it on again after you sign in.
- Messages pass through the push service of whoever makes your browser: Google, Apple, Mozilla or
  Microsoft. They are encrypted, so the service cannot read them; it sees which device gets a message, when
  and how large it is. The text names the printer and what happened, without people's names, notes or file
  names.

### Chats

Link a chat here, see the chats you have linked and turn notifications to one of them off.
[Set up the Telegram bot](../getting-started/telegram-bot.md#4-link-your-chat) and
[Set up Google](../getting-started/google.md) show each step.

## What and when

Notifications come in three shelves:

- **Now**: someone is needed now. A print stopped, filament ran out, a printer needs a check.
- **Visit**: waits for the next visit. A print finished and its plate needs clearing.
- **Dispatcher**: starts and orders. A print did not start, an order lacks details. This shelf is for
  the people who start prints and take orders.

The table has a row per shelf and a column per channel the farm has a bot for, and a **Push** column once
you have turned push on in a device. Each cell is **With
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
  for the morning. Turned on, it comes to your chats and devices at once, with a sound.
- The grouping window, what happens to messages already sent, the delay of the message about the next
  visit and when the chat asks about your shift end. Each follows the farm until you change it.
- How you hear of [a spool that will run out](#a-spool-that-will-run-out).
- **Quiet hours** and **Do not disturb**: see below.

### Messages already sent

**Messages already sent** sets what the bot does with a message once what it told about is over, such
as a plate that was cleared:

- **Leave as sent**: nothing changes.
- **Mark as closed**: the line ends with ✓ and why, such as "Whiskers: print finished ✓ plate cleared",
  and its buttons go.
- **Remove**: the line leaves the message, and a message with nothing left in it goes from the chat. A
  message that waits for nobody, such as "Tiger: back online", free printers or a visit that is over,
  goes a day after it was sent.

A message about a stopped print gets its ✓ under **Leave as sent** too. Telegram lets the bot delete its
messages for two days, so older ones stay. Your private chat follows your choice; a group chat follows
the farm's. Push notifications always leave the device once they are over.

### A spool that will run out

Two settings say how the bot tells you that the spool of a running print will most likely not last.

**A spool that will run out before its print ends**:

- **Plan a visit for it**: the message about the next visit comes for the spool too, also when no plate
  waits. This is the default.
- **Name it with the plates**: the visit stays at the time of the plates, and a line names the spools that
  run out before it. When no visit to plates is planned while you are there, the spool gets a visit after
  all.

**A spool that will run out when nobody is there**:

- **Quietly, in the farewell**: the evening message says which printer will wait and until when. This is
  the default.
- **At once, with a sound**: "Luna: change the spool now" comes while you are still on site. It is on the
  **Now** shelf and follows what you chose for it.

![A spool that will run out when nobody is there: As in the location is chosen, then Quietly, in the farewell and At once, with a sound](../../screenshots/en/spool-runout-away.png)

For example, at 21:20 the farm sees that the spool on Luna ends around 00:40, and the next person comes at
08:00. With **At once, with a sound** you hear of it at 21:20 and change the spool before you leave.

Your own choice comes first, then the location's, then the farm's. **As in the location** follows them. A
group chat follows its location, else the farm. An admin sets the farm's choice under **General** and a
location's in **Farm settings**, **Locations**. [A spool that will run out](chat-bot.md#a-spool-that-will-run-out)
shows the messages.

### Quiet hours and reports

Quiet hours apply to all your chats and to push. Set the days and times under **Every week**, as
[Set up the Telegram bot](../getting-started/telegram-bot.md#quiet-hours) describes. Then choose what
each shelf does inside them, under **Inside quiet hours**:

- **As by day**: nothing changes, a notification rings as it would by day.
- **Silent**: it comes without a sound. Quiet hours did this before, and it is still the default.
- **Into the report**: nothing comes at night; the notification goes into the morning report. Push has no report, so
  there the notification waits in the app.

**Danger to the hardware still rings** sits under **Now**: heaters left on, overheating, a shorted
driver and under-voltage ring even when **Now** is silent or goes into the report. With **Now** on **As
by day** everything on it rings anyway, so the switch is not shown.

Under **Reports**, tick a channel to get a report there:

- The **Evening report** comes when quiet hours start: which printers print through the night, which
  finish before the morning and stand until then, and which are free with nothing to do.
- The **Morning report** comes when they end: how many prints finished, which failed and why, how many
  plates wait to be cleared and when the first visit is, then what the night held for the report.

For example, Whiskers is quiet from 23:00 to 07:00, has **Visit** on **Into the report** and the morning
report in Telegram. Finished prints send nothing at night, and at 07:00 one message says:

```
Overnight: 7 finished, 1 failed (Whiskers-37: detached from the bed).
8 plates wait to be cleared. First visit at 09:30.
```

A night where nothing happened is one short line: "Quiet night: nothing finished or failed." Each
report comes once, at the local time of the window, also on the night the clocks change.

Press **Save quiet hours** when you are done.

![Quiet hours on What and when: the week, Inside quiet hours with Visit into the report, and the morning report in Telegram](../../screenshots/en/quiet-hours.png)

## Groups

Admins only. Every linked group chat is here, one under another. A group has its own table with one
column, since a group lives in one channel, and its own single kinds. Groups do not follow the defaults
for people: a new group gets **Now** with sound and nothing else. Press **Save** under the group.

For example, the "Night shift" group in Telegram gets **Now** with sound and **Visit** silently, so the
night's finished prints are there in the morning.

A group has its own **Quiet hours** too, in a fold under its table: the week, what each shelf does
inside it and the two reports, as above. **From the staffed hours** fills the week from the staffed
hours of the group's location: quiet from the end of each staffed day until the next one starts. In a
Telegram group with the day thread, the reports go into the day's thread; elsewhere they are a message
of their own. The evening report in Telegram comes without a sound.

![The Night shift group with its Quiet hours open: weekday evenings, Visit and Dispatcher into the report, and the morning report on](../../screenshots/en/notification-group-quiet.png)

**Day thread and replies** opens the rest of the group's settings: the day thread, what its first message
shows, the replies and whom a danger reply mentions
([Work from the chat bot](chat-bot.md#the-day-thread-in-a-telegram-group)).

On a farm with several locations, **Location** in the same dialog ties the group to one of them. The
group then gets the notifications, visits and reports of that location, and the news about the whole
farm, such as a clearing hold. With **Every location** it gets everything. Danger, such as an overheated
driver, and a print block you post in the group chats never go unheard: when no group of that messenger
would hear about the location, every group gets them. Danger from another location then starts with its
name.

For example, the "Workshop" group follows the Workshop, so a paused print in the Cattery does not appear
there. If the Cattery has no group of its own, an overheated driver there does: "Cattery: Mittens: a
stepper driver overheated".

![The Groups section with the Night shift group: its table, Single kinds and Day thread and replies](../../screenshots/en/notification-groups.png)

## Defaults for people

Admins only. The same table and single kinds, for everyone who has not changed a cell, with
a **Push** column always there. A change here
reaches every person's **From the farm** cells at once, and leaves the cells people changed alone.

## General

Admins only. When the farm reports a printer offline, the grouping window, what happens to messages
already sent, how long the delivery log is kept, when the chat asks about the shift end, how people hear
of a spool that will run out, the visit call timings and when dispatchers hear of free printers. These were on **Farm settings**, **General** before.

Connecting a bot stays in **Farm settings**, **External services**.
