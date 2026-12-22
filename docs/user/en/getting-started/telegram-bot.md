---
title: Set up the Telegram bot
description: How to create the farm's Telegram bot, start its service, link people's chats and a group chat, and what the bot sends.
---

# Set up the Telegram bot

The bot brings the farm to Telegram: it tells people when a print finishes or a printer needs them, when
to go to the farm, and lets them clear a plate with one button. At the end of this page the bot runs
next to the manager and your own chat is linked to it.

A farm can skip this page. Everything the bot does is also in the web app.

## 1. Create the bot in Telegram

1. In Telegram, open a chat with @BotFather and send `/newbot`.
2. Give the bot a name people will see, such as "Cat farm", and a username that ends in `bot`.
3. @BotFather answers with the bot's token. Keep it for step 3.

## 2. Give the bot a token for the manager

The bot talks to the manager the way any other program does, with an API token.

1. Sign in as an admin, open **Your account**, then the **Tokens** tab.
2. Press **Create token**. Fill in **Name**, such as "telegram", and under **Permissions** tick
   `channels.link`, `notifications.view` and `printers.view`.
3. Press **Create token** and copy the token now. The manager shows it once.

## 3. Start the bot's service

The bot runs as the `telegram` service of the Compose stack from [Install the manager](install.md).

1. In `.env`, set `TELEGRAM_BOT_TOKEN` to the token from @BotFather and `PB_API_TOKEN` to the token from
   step 2. Find the line `# COMPOSE_PROFILES=telegram,google-chat,cloudflared`, remove the `#` and keep
   only the services you run: `COMPOSE_PROFILES=telegram`.
2. Start it:

   ```sh
   docker compose up -d
   ```

3. Open **Farm settings**, then **External services**, then **Telegram**. Once the bot has connected,
   it names the farm's bot, for example "The farm's bot is @catfarm_example_bot". If it does not,
   `docker compose logs telegram` names a missing or wrong variable.

## 4. Link your chat

Each person links their own chats, and a chat gets what that person may see.

1. Open **Notification settings** (the gear on the **Notifications** page), then **My channels**.
2. Under **Telegram**, press **Get a link code**.
3. Scan the QR code with your phone, or open the link, then press **Start** in Telegram. You can also
   send `/link` and the code to the bot. The code works once, for 10 minutes.

![The Telegram section of My channels, with the farm's bot, the Get a link code button and a linked chat with its Send notifications here switch](../../screenshots/en/telegram-link.png)

The chat appears under **Linked chats**. A private chat gets messages in your language and time zone.
To stop them, send `/unlink` to the bot or press **Unlink** in the same place.

To keep a chat linked but quiet, turn off **Send notifications here** under it. The chat then gets no
notifications, visit reminders or questions until you turn it on again, while its commands and the
buttons of earlier messages keep working.

## 5. Link a group chat

A group chat lets the people of the farm see the same messages, for example the reminders to go to the
farm.

1. Add the bot to the group in Telegram.
2. Get a link code under **My channels**, as above, and send `/link` and the code in the group.

A group chat gets messages in the farm's language and time zone. Visits of the location's working hours,
which name nobody, are announced in group chats only.

The group appears under **Linked chats** of the person who linked it, with its own **Send notifications
here**. That person or an admin can turn it off.

A linked group keeps a day thread: one pinned message a day that shows when to go, today's visits and
who will be there, with the bot's replies under it
([Work from the chat bot](../daily-work/chat-bot.md#the-day-thread-in-a-telegram-group)). To let the bot
pin that message, make it an admin of the group with the right to pin messages. An admin sets what the
group gets under **Farm settings**, **External services**, **Telegram**, **Linked groups**.

## What the bot sends

- **Notifications**, such as a print finished, a printer that needs a check, or a print paused because
  the filament ran out. A print that stops or is lost comes at once; the rest that arrive close together
  go out as one message, and **Grouping window (seconds)** on the same tab sets how close. Who gets which
  message is in [Work from the chat bot](../daily-work/chat-bot.md#who-gets-which-message-and-when).
- **One message per visit**: the planned visit, then "Time to go" with **I'm going**, which rings once.
  The same message then says who is on the way and when the visit is done. A group chat and the
  private chats of the people on shift get it; see
  [One message per visit](../daily-work/chat-bot.md#one-message-per-visit). A group with a day thread
  gets only "Time to go", as a reply to the day's pinned message.

Under the visit message of the person on the way the bot shows **Cleared**, **Cleared, repeat** and
**Rejects…** for each printer, and under a print paused for a runout **Spool replaced**. A press acts as the person who pressed it, with their
permissions: clearing needs `printers.operate`, a repeat also `prints.start`. In a group chat, a press
works only for someone who has linked their own private chat with the bot.

In a private chat you can also tell the manager when you are at the farm, with commands such as
`/leaving 18:00` or `/break 14:00`. Type `/` in the chat for the list. `/help` says what the bot does and
how to link a chat; in a linked chat it lists the commands that work there. [Work from the chat bot](../daily-work/chat-bot.md) describes every command and
button.

## Let the bot reset passwords

Someone who forgot their password can send `/password` to the bot in their own linked chat. The bot answers
with a link that sets a new password. It works once, for 15 minutes, and saving the password signs the person
out everywhere. The bot makes at most three links an hour for one person.

This is off until you turn it on, because it changes what a stolen phone or a stolen token can do: whoever
gets into a person's Telegram, or gets the bot's token, can then set that person's password. Admins are
no exception. To turn it on:

1. Set the farm's **Public address**, which the link starts with.
2. Make a new token as in step 2, and tick `passwords.reset` besides the other three permissions.
3. Put it into `PB_API_TOKEN` in `.env` and run `docker compose up -d`. Then revoke the old token.

Without that permission the bot answers `/password` by sending the person to an administrator. The Google
Chat bot has no such command.

## Quiet hours

Quiet hours keep your phone quiet at night. By default the bot still writes to your private chat, but
without a sound, so in the morning everything is there and its buttons work. You can also let a shelf
ring as by day, or keep it for a morning report
([Quiet hours and reports](../daily-work/notification-settings.md#quiet-hours-and-reports)). Group chats
have their own quiet hours; the web app is not affected.

1. Open **Notification settings**, then **What and when**.
2. Under **Quiet hours**, tick the days and set when quiet starts and ends. A window that ends earlier
   than it starts runs into the next day: Friday 23:00 to 10:00 lasts until Saturday morning.
   **Same as Monday on every day** copies Monday to the whole week.
3. Press **Save quiet hours**.

![The Quiet hours section of What and when, with a window every night and Visit into the report](../../screenshots/en/quiet-hours.png)

Times follow the time zone of your account. Warnings about danger to the hardware still ring: heaters
left on without a print, a long pause with a hot nozzle, an overheating host, board or stepper driver, a
shorted driver, and under-voltage. Turn off **Danger to the hardware still rings** to get those silently
too.

For a quiet stretch outside your usual hours, use **Do not disturb**: **1 hour**, **3 hours**, **Until
morning** (the end of your next quiet hours, or 08:00 without any) or a time you type. In Telegram,
send `/quiet` to the bot for the same buttons. **Turn the sound back on** ends it early; your weekly
hours stay.

Quiet hours count on shift too: a reminder to go to the farm during your quiet hours also arrives
without a sound.

## Wake me when a print stops at night

While nobody is on shift, a paused, failed or lost print waits for the morning. If you want to hear of it
at once, turn on **Wake me when a print stops at night** under **What and when** and press **Save my
settings**. Your quiet hours still apply to it.

## Choose what comes, and how

Which notifications reach your chat, and with or without a sound, is up to you. An admin chooses the same
for each group chat. [Choose what reaches your chats](../daily-work/notification-settings.md) shows the
table.

## Next

[Set up Google](google.md), or skip it and [send files from a slicer](slicer-address.md).
