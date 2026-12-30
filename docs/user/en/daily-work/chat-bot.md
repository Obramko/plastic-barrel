---
title: Work from the chat bot
description: The commands of the Telegram and Google Chat bots for the people at the farm, questions and commands in plain words, the messages they send, what each button under a message does, quiet hours in Google Chat and the day thread of a Google Chat space or a Telegram group.
---

# Work from the chat bot

If the farm runs a bot in Telegram or in Google Chat, you can do much of the daily work without opening the
app: say when you are at the farm, answer "I'm going" and clear plates. Both bots send the
same messages with the same buttons and read the same commands, except that only the Telegram bot answers
[questions in plain words](#ask-the-farm) and does [what you tell it in plain words](#tell-the-farm-what-to-do). At the end of this page you know every
command and button the bot has for you, and where Google Chat differs.

The owner sets the bot up, and you link your own chat once; both are in
[Set up the Telegram bot](../getting-started/telegram-bot.md) and
[Set up Google](../getting-started/google.md#10-set-up-the-google-chat-bot). If you link chats in both,
each gets your notifications. A button acts as you, with your permissions. Most need `printers.operate`,
which operators and admins have.

The bot speaks the language of your link. A group chat gets the farm's language.

## Commands

Type `/` in the chat to see the list. In Google Chat the list holds the commands the owner entered in the
Chat app's configuration; the bot also reads any command below typed as text. In a Telegram group chat
or a Google Chat space only `/status`, `/confirm`, `/link`, `/unlink` and `/help` work, and in Telegram
`/ask` too; the rest are about one person and work in your private chat. In a space or a Telegram group, the presence buttons of
the day thread do the same as those commands.

| Command | What it does |
|---|---|
| `/status` | whether auto starts are on, how many printers print, wait to start, wait, are out of service and need a check, and the next visits |
| `/leaving` or `/leaving 18:00` | you leave now, or at that time |
| `/break 14:00` | you take a break until that time |
| `/staying 23:00` | you stay until that time |
| `/coming tomorrow 10:00-20:00` | you come at those hours |
| `/dropby 20:00` or `/dropby 20:00-20:45` | you drop by for a short while; a visit is planned for it. With one time, the drop-in lasts as long as the farm setting **A drop-in lasts, min** says |
| `/skip tomorrow morning` | you are away for that part of a day |
| `/confirm` or `/confirm Luna` | the starts that wait for a person, or confirm Luna's start (see [Confirm a start](confirm-starts.md)) |
| `/quiet` | do not disturb for a while, or see your quiet hours (see [Quiet hours](../getting-started/telegram-bot.md#quiet-hours)) |
| `/password` | get a link that sets a new password, in Telegram only (see [Let the bot reset passwords](../getting-started/telegram-bot.md#let-the-bot-reset-passwords)) |
| `/ask what is Luna printing?` | ask in plain words; in Telegram, when the farm has an AI for it (see [Ask the farm](#ask-the-farm)) |
| `/link CODE` | link this chat to your account |
| `/unlink` | stop the messages in this chat |
| `/help` | what the bot does and how to link a chat; in a linked Telegram chat, the commands that work there; in a linked Google Chat, that typing `/` lists them |

A command sent without its time asks for it with buttons, such as **Now**, **In 30 minutes** and **Other
time…**. A time can be typed the way a phone keyboard allows: `18`, `18:30`, `18.30`, `18 30`, `18-30` or
`1830`, and hours as `10-20` or `10:00-20:00`. A time already past today means tomorrow. Besides `today`,
`tomorrow`, `morning`, `afternoon` and `now`, the bot takes the Ukrainian words «сьогодні», «завтра»,
«зранку», «вдень», «після обіду» and «зараз». On a farm with several locations, add the location's name
as the last word.

The bot answers each change with **Noted:** and what it understood.

`/status` opens with **Auto starts: on** or **Auto starts: off**. A printer out of service is counted
as "out of service" whatever is on its plate: nobody is asked to clear it or to check it while it is
being repaired. Heat counts as "heating" only for a print that runs or that the farm starts: a printer
measuring its bed is "measuring the bed", and heat with no print behind it (set by hand or left by a failed
job) is "heating with no print". A printer that has just prepared a print from its own screen counts as
"heating". `/status` ends with up
to three visits of today and tomorrow: when, who is expected and which printers they clear. While auto
starts are on, these include the visits for the plates the queue player will start. A visit in the
location's working hours names nobody. In a group chat that follows one
location, the visits are that location's.

```text
Auto starts: on
Printers: printing 3, waiting to be cleared 1, out of service 1
Next visits:
now (Whiskers): Luna
23:10 (Whiskers and Socks): Tiger and Mittens
tomorrow 09:00: Oscar
```

With none planned the last line reads "Next visits: none today or tomorrow", and during a clearing hold
"Next visits: none while clearing is on hold".

## Ask the farm

When the owner has [connected an AI](../getting-started/ai-connections.md) for questions, you can write to
the Telegram bot in plain words. In your private chat, just write the question:

```text
what is free for PETG next?
how much black PETG is left?
who cleared Tiger yesterday?
how do I connect Spoolman?
```

The bot answers from what the manager knows at that moment: printers, visits, who is at the farm, queues,
orders, spools, the catalog and the prints of the last 7 days. It tells you only what you may see in the app.
A question about how to do something gets an answer from this documentation, with a link to the page. Such
an answer comes in numbered steps, with the names of buttons in bold. When a picture from the documentation
helps with a step, the bot sends it after the answer. An answer about one plate, one part or what one printer
prints can come with its picture, if the farm has one. There are never more than two.

- **A question changes nothing.** Asked to stop a printer or change an order, the bot says how you can do that
  yourself, unless the owner has turned on [commands](#tell-the-farm-what-to-do).
- **It refuses other subjects.** It talks about the farm, 3D printing and the manager.
- **It may not know.** When the farm's data does not hold the answer, it says "I don't know that". It
  says so too when the model names a time or a larger number that the farm's data does not hold.
- **General advice stands apart.** For a question such as "why does PETG string?" the bot may add what the
  model knows about 3D printing, under **General advice from the AI, not from your farm's data**. Treat it as
  advice from a stranger: the farm did not check it.
- **It can show you a printer.** Write "show me Luna" or "what does Luna's camera see?", and the bot sends what
  the printer's camera sees at that moment, with the time under it. It does so only when you ask to see the
  printer: "what is Luna printing?" gets words. When the camera is off or does not answer, the bot says so. The
  light comes on for the picture if **Auto light** is on for that printer. The picture does not go to the AI.
- **It keeps password links from the AI.** A message with a password link or an access token in it does not go
  to the AI, also as the caption of a photo, and the bot tells you so. It cannot check the photo itself, so
  do not send a screenshot of such a link.
- **It remembers for ten minutes.** After "what is Luna printing?" you can ask "and Tiger?".
- **A reply is about that printer.** Reply to a message about Luna with "why did it stop?", and the bot knows
  you mean Luna. A message about several printers does not say which one you mean, so name it.
- **It looks at a photo.** If the owner allowed photos, send one with your question as the caption, such as
  "why are there gaps?". A photo without a caption gets a line that asks for the question.

In a group, write `/ask` and the question, in the caption too when you send a photo. A message that mentions the bot works too if the bot is an admin
of the group. Everyone in the group reads the answer, so it holds only what both you and the person who
linked the group may see. That goes for a picture from a camera too: everyone there sees it, and whoever stands
at the printer is in it. In a group that follows one location, printers, people, queues and prints are
that location's; orders and stock are the whole farm's. You need a linked private chat of your own.

The owner limits how many questions a person and the farm may ask; at the limit the bot says when to ask
again. If your account may not ask, the bot says so: the `questions.ask` permission allows it.

In the app the same questions go into **Help**, at the bottom of the menu, or under **More** on a phone. There
an answer can also link to a page of the app, such as **Filaments**, and its pictures stand in the answer itself.
A picture from a printer's camera stays as it was when you asked; ask again for a new one.
Press a picture to see it on the full screen. **Escape**, the cross or a press beside it closes it.

![Help: a question about a print with a one-line answer, one about Spoolman with an answer in three steps, and a link to the page](../../screenshots/en/help-dialog.png)

## Tell the farm what to do

When the owner has turned on [commands](../getting-started/ai-connections.md#choose-how-the-bot-understands-commands),
you can also write to the Telegram bot what you want done, in your private chat:

```text
put 40 handles into Night
pause Tiger
we have 37 handles, I counted them
```

The bot does nothing yet. It shows a card with what it understood, and a button does it:

```text
Add to the queue Night, last?
Wand handle, 40 pcs, outside orders
Plates: Wand handles
Colour: any

[Add] [Change…] [Cancel]
```

You can tell it to:

| What | For example | Permission |
|---|---|---|
| put a part or a plate into a queue | "put 40 handles into Night" | `queues.rows`; `prints.start` for a printer's own queue |
| pause a print | "pause Tiger", "pause Tiger and Luna" | `prints.pause` |
| go on with a paused print | "resume Tiger" | `prints.pause`; `prints.start` when it waits for a filament change |
| cancel a print, one at a time | "cancel the print on Tiger" | `prints.cancel` |
| pause a part, a product, a queue or an order, and resume it | "don't print clips until Monday" | the same as [in the app](queues.md#pause-a-queue-a-row-a-part-or-a-product) |
| correct how many parts an order has made | "we have 37 handles", "found 5 more" | `orders.manage` |
| write down which spool is on a printer now | "change the spool on Tiger T0, galaxy red", "Tiger has spool 41 now" | `printers.operate` |
| load or unload filament | "unload the filament from Tiger, T1", "load filament on Luna" | `printers.maintain` |

You need the `commands.give` permission as well; operators, dispatchers, managers and admins have it. For
anything else, such as a new order or a new nozzle, the bot says that it cannot do it, and where it is in the app.

- **It asks what it cannot tell.** "Which queue?" comes with a button for each queue. The likeliest answer is
  first and green, with ✅. When none fits, press **Something else** and write the answer. Your next message
  is the answer only after you pressed **Something else** or **Another number**, or when you reply to the
  question; any other message is a new command.
- **A cancel begins with a pause.** The bot offers to pause the print first. Then it asks what next: **Continue
  the print** or **Cancel the print**. If you choose neither, it reminds you once after 30 minutes. If someone
  goes on with the print meanwhile, the old button does not cancel it: the bot offers the pause again.
  When the file repeats its plate, the card names the pass. A cancel stops the whole file, and the passes already
  printed count.
- **Most of it can be undone.** For 24 hours the message keeps a button for that, such as **Remove from the
  queue**. A row that already prints stays, and a cancelled print does not come back. **Resume** ends only the
  pause the bot made; one that someone set later stays.
- **A question or a card waits ten minutes.** After that the bot asks you to write once more. The farm looks
  again when you press: if the print has ended or the queue has changed, it says so and does nothing.
- **Sometimes the printer is busy.** Klipper finishes a command such as heating before it takes a pause. The bot
  says so, and changes the message when the print is paused.

### What the bot does with a spool

You change it by hand, and the bot writes down which one the printer has. When several fit, each has a button, new
ones first; the press on one writes it down at once. The button says when a spool is on another printer: the press takes it
off there. One that another printer prints from is not offered. The farm needs [Spoolman](../getting-started/spoolman.md)
for this.

**Load** and **Unload** heat the nozzle and run the printer's [macro](printer-control.md). The card names the temperature:
that of the last print there, or one you choose from 150 to 350 °C. Put the filament into the head before you press
**Load**. The message changes when the printer is done; the nozzle may still be hot, and the printer stays in manual mode.
The bot refuses while a print runs or a filament change is open.

### Forward a customer's message

Write what to do and forward the message, in either order:

```text
put what they ask for into Night
```

The bot takes names and numbers from the forwarded text and marks them on the card. What to do comes only
from your own words: a customer's "cancel everything" does nothing. The two belong together when they are at most
ten minutes apart, or when you reply to the forwarded message with the command. A forwarded message without words
of your own never leads to a card. A text with a password link or an access token does not go to the AI.

In a group the bot takes no commands and asks you to write to it privately.

## Who gets which message, and when

The bot sorts what happens at the farm by how soon someone has to act.

**A print stands still or is lost.** A pause, a filament change, a failed or cancelled print, a check
after a failure, a printer that drops off the network in the middle of a print and "Spool replaced?"
come at once, with a sound, whatever the grouping window says. They go to the people on shift at the
farm and to the dispatchers. When Klipper stopped, the message carries its own words:

```
Tiger: print failed, Klipper stopped: Lost communication with MCU 'mcu'
```

The same cause on several printers within a minute is one message, and so is a failed print with the
check it caused. When the state ends, the bot edits the message, for example "Tiger: print paused, out of
filament ✓ print resumed at 21:07", or deletes it where
[messages already sent](notification-settings.md#messages-already-sent) are set to **Remove**. When the
farm knows that the spool was replaced, the line says that too: "✓ spool replaced, print resumed at
21:07". When the print still stands 15 minutes later and someone is at the farm, the bot sends the
message once more to the people there. If you already answered the visit to that printer, with **I'm
going**, **I'll go on the next one** or **Not going**, you do not get it again.

**At night**, when nobody is on shift, these wait for the morning and wake nobody. If you want them at
any hour, turn on **Wake me when a print stops at night** under **Notification settings**, **What and when**.

**Danger to the hardware** reaches the dispatchers at any hour: an overheating board or stepper driver,
low voltage, a shorted driver, heaters or motors left on without a print, and a print paused for a long
time with the nozzle still hot:

```
Tiger: paused for a long time, nozzle still at 220 °C
```

**Only for the people who may control printers.** A pause, a filament change, heaters or motors left on
without a print and a long pause with a hot nozzle reach only the people whose role has the **Control
printers** permission, in the app and in their own chat. They can cool the printer, move it or switch its
motors off from the printer's **Control** tab. A person who may only clear plates and start prints does not
get them, even on shift. Group chats still get them.

**For the dispatcher.** A start or a repeat that did not begin goes at once, with a sound, to the person
who started it and to the dispatchers. A printer that goes offline with no print running, a bed out of
level and a light that stays on go to the dispatchers without a sound; the last two only once they have
lasted five minutes. Telegram sends these silently; Google Chat cannot send a direct message without a
sound, so there they ring like any other message.

**Offline and back.** A printer that went offline says so when it answers again, with one silent message
to the people who got "went offline":

```
Tiger: back online
```

When every printer of a location drops within two minutes, the printers are rarely to blame: the server
has most likely lost its network or VPN path there. Instead of one "went offline" per printer you get
one message for the location, and one more when the printers answer again:

```
Cat room: the server lost the link to every printer (Tiger, Mittens, Socks). Most likely the network or VPN, not the printers.
Cat room: the link to the printers is back (Tiger, Mittens, Socks).
```

The second message waits until every printer is back, or two minutes after the first one returned. A
printer still down then gets its own "went offline". A single printer that drops while the others still
answer is told about as before.

**Free printers.** When a plate was cleared and nothing has started on that printer five minutes later,
the dispatchers get one silent message for the printers cleared in one visit, whatever their shift:

```
Free and waiting for a print: Mittens, Tiger. Cleared by bob at 21:38
Mittens: in Manual
Tiger: nothing in its queues takes its white PLA
Started since: Socks
```

It names only the printers the scheduler will not start: every one while the scheduler is off, and
otherwise a printer in Manual and a printer in auto whose queues give it nothing, with the reason. A
printer the scheduler starts, or whose start waits for someone to confirm it, is left out, and so is a
printer out of service, waiting for a check or under a print block. The message changes as printers
start, and says "All started" once they have. The owner sets the five minutes under **Farm settings**:
**Tell dispatchers of free printers after**; 0 turns these messages off.

**Only in the app**: checks after the manager restarted, files waiting to be linked, a printer database
limit and a printer that uses another Spoolman.

"Print finished" no longer comes on its own: the visit message lists the printers to clear. To get it
for every printer as before, set the **Visit** shelf to **With sound** or **Silent**
under **Notification settings**, **What and when**
([Choose what reaches your chats](notification-settings.md)).

A dispatcher is anyone who holds the permission `prints.dispatch`: the built-in **Dispatcher** role
and the admins. Give it to the person who starts the prints.

## Messages and their buttons

### One message per visit

Each chat holds one message about the next visit at a location, and it changes as the visit does. It
rings once, when it is time to go.

```
Visit at 10:50: Mittens, Socks, Tiger, Luna (4 printers)
```

First the planned visit, without a sound. When a first group of the visit's printers is ready, and no
other printer of it is ready within five minutes, the bot calls: the planned message goes and a new one
rings.

A paused print rings by itself, for example when its filament ran out. When a visit is only about such
printers and their message already rang for you, "Time to go" comes without a sound. If you chose
**I'll go on the next one**, the new call rings.

A private chat gets the planned visit only while its person is on shift and will still be on shift at
the visit's time. With a shift until 22:00, a visit planned for 01:30 reaches the group chat but not your
private chat.

```
Time to go: Mittens, Socks, Tiger (3 printers)
Next visit at 10:50: Luna
[I'm going] [I'll go on the next one]
[Not going]
```

- **I'm going** tells the others you are on your way. Your message becomes "You are on the way:
  Mittens, Socks, Tiger" with **Cleared**, **Cleared, repeat** and **Rejects…** for each printer, and
  **Not going** to take it back. The others see "socks is on the way (since 10:41)".
- **I'll go on the next one** appears when another printer is ready soon after the call. The message
  says "You go at 10:50", nobody else is called meanwhile, and at 10:50 you get one new call with every
  printer. **Going now** changes your mind.
- **Not going** tells the bot you are not going to this visit. You are not called for it again.

The call goes to people in turn: first to the person on shift who cleared plates last today, or to
everyone on shift when nobody has yet. When nobody answers in ten minutes, everyone else on shift is
called. A person in quiet hours is passed over at once. If you were called and someone else answers,
you get one message, "ann is on the way (since 10:41), no need to go." When everyone on shift says
**Not going**, the message reads "Nobody is going", keeps **I'm going**, and the dispatchers hear of
it.

A printer that becomes ready after the call joins the message. The message names printers whose spool
must be changed, those to look at and those to check, and what to bring, such as "Take: Cat PLA Black ·
Whisker Works, 2 spools". The filament reads the way the farm shows a spool: the first line chosen under
[How a spool is shown](../getting-started/spoolman.md#how-a-spool-is-shown), and the maker when that is
ticked. The spool number and the comment stay out, since you bring any spool of that filament. A
filament entered by hand reads as its material and colour, such as "PLA, black".
When the farm heats a paused nozzle for the person on the way, the printer says so: "Change the spool:
Tiger (nozzle heating to 220 °C)". A printer the farm does not heat gets no words about its nozzle. See
[The farm gets ready for you](your-day.md#the-farm-gets-ready-for-you).

The message also says where **Cleared, repeat** will not work, for reasons you can fix before you go:
no spool known on the printer, an order that refuses the colour, a print with no plate version, or a
plate for several tools on a printer that keeps one spool. On a printer with a spool per tool the reason
names the tool, as in "Luna (T1: no spool known)". A spool that may run short gets a line of its own, and its
filament is in the Take line:

```
“Cleared, repeat” will not work: Tiger (no spool known)
Luna: change the spool before the repeat, or it stops at 20:50 and waits until 08:00
Mittens: the repeat uses the spool up; it runs out between 15:10 and 15:40
Take: Cat PLA Black · Whisker Works, 2 spools
```

The first kind of line comes when nobody would change the spool soon after it runs out: the repeat
does not start unless you change it. The second comes when someone would: the repeat starts and pauses
at the runout. See [Clear a plate](clear-plates.md#rejects-and-a-repeat).

When no printer of the visit waits any more, the message says what the visit did, such as "Visit done
at 11:06: 2 printers cleared, 1 spool replaced". It counts only what the farm recorded: plates
cleared, spools replaced and checks confirmed. A print that went on after a runout counts as "1 print
resumed" when no spool change was recorded. If the farm records one a moment later, the bot corrects the
message.

Google Chat cannot send a message without a sound, so a Google Chat chat gets no planned visit; it gets
the message once it is called, with a sound also after a paused print. The owner sets the three times under **Farm settings**: **Call when no
other printer follows within**, **Offer "I'll go on the next one" within** and **Call everyone else
after**.

### A spool that will run out

The farm estimates when the spool of a running print runs out. When it will more likely than not run out
before the print ends, the message about the next visit says so, without a sound:

```
Visit around 08:55: Mittens, Socks (2 printers)
Change the spool: Mittens, Socks
Take: Cat PLA Black · Whisker Works, 2 spools
```

The time is an estimate, so it reads "around". Some spools last half an hour longer or shorter. Once that
time has passed and the print still runs, the message says "Mittens: the spool runs out any moment". The
line goes when you change the spool, when the print ends, or when a new estimate says the spool lasts.

The visit can also stay at the time of the plates, with the spools on a line of their own:

```
Visit at 10:20: Mittens, Socks, Tiger (3 printers)
The spool runs out before that: Mittens around 08:55, Socks around 09:00
```

Neither calls you to a visit. The phone rings when the print has stopped, as for any paused print.

When nobody will be there as the spool runs out, the [farewell](#the-farewell) names the printer. You can
have it at once instead, with a sound, while you are still on site:

```
Luna: change the spool now. It runs out around 00:40, and the printer waits until 08:00.
```

This comes once per print, and only when the printer would wait longer than **Runout advice for idle
printers up to** in the scheduler settings. Both choices are in
[Notification settings](notification-settings.md#a-spool-that-will-run-out).

### The greeting

The bot greets you as your shift begins, in a new message. When a printer already waits, it is the
call itself; otherwise it is the planned visit, without a sound. It also says what went to nobody
while nobody was at the farm and is still open: pauses, failures and checks. Only the first message
of your shift greets you: if something else reaches you first, such as a paused print, that shift has
no greeting.

```
Good morning. Time to go: Mittens (1 printer)
While nobody was here:
05:50 Whiskers, Smokey: print failed, Klipper stopped: Lost communication with MCU
```

When the farm was empty and nothing came up in that time, not even something that has cleared since,
it says "Nothing happened while nobody was here." When someone else was already on shift, it names
the next visit alone. After a break, such as lunch, you are
not greeted again. Google Chat cannot send it without a sound, so there it rings.

A greeting with nothing after it is not sent. When no visit is planned and nothing went to nobody, as
on a farm whose queues are done, your shift begins without a message. The greeting then goes with
the first message of your shift that has something in it, such as the planned visit once someone
starts a print, and it says the part of the day that message goes out in: "Good afternoon" at 14:00,
even if your shift began at 08:00. A farm that stands still for days sends no messages at all.

### The farewell

When the farm needs nothing more from you that day, the bot says goodbye. It goes by what you did,
not by the clock: some minutes after the last work at the farm (the same delay as the planned visit),
once the next visit is after your shift ends. It waits for the end of your day: when you go to lunch or
leave for a while and come back the same day, it says nothing then.

```
That's all for today, thank you. While nobody is here:
Mittens ends at 01:30 and waits until 08:00
Luna prints until 09:40
Socks: the spool runs out around 00:40, then it waits until 08:00
Next: ann at 08:00
```

It names the printers that wait for a person until the next one comes, the prints that go on, the prints
whose spool will run out, and who comes next. A colleague who is already at the farm and stays on after you is not "next": the farewell
names them as "Still on site: whiskers", and then nothing waits for nobody. It comes without a sound, once a shift, and changes in place if more work changes what
happens overnight. It does not end your shift: if the farm needs you again before you leave, you get
the message as usual, and the first one opens with "Sorry, something came up after all. Have a look if
you still can." Group chats get no farewell.

### Notifications and their buttons

**Print finished**, for people who asked for it, with three buttons:

- **✅ Cleared**: every part is good.
- **🔁 Cleared, repeat**: every part is good, and the same plate prints again (needs `prints.start`).
  It is left out when the farm starts the printer's next plate by itself, as in the app.
- **🗑 Rejects…**: opens **❌ All rejected**, **◐ Some rejected** and **🔧 Repair, all rejected**, and
  asks how many of each part were rejected, one part at a time. Press the number, such as **1**, or **✏️** to type it. A part with more
  than ten on the plate offers only its lowest number and **✏️**. The numbers start from the objects the
  printer skipped, since those are rejects already. After the last part the plate is cleared with your
  numbers. **↩ Back** returns to the part before. Counting needs `prints.reject`.

**🔧 Repair, all rejected** is for a printer that is broken itself. It shows the reasons in place of the
counts, two per row: Clogged nozzle, Adhesion problem, Extruder problem, Mechanical problem, Heating,
Sensor or probe, and Other on its own row. A press ticks a reason ("✓ Clogged nozzle") or unticks it.
**Other** asks "Write what happened to Mittens in your next message."; your next message in that chat
becomes the note. **✅ Done** clears the plate with every part rejected and switches the printer to **Out
of service** in one step, with nothing ticked too, and the bot answers what it recorded, such as
"Cleared, all parts rejected. Mittens is in repair: clogged nozzle." **↩ Back** returns to the counts.
It needs `prints.reject`.

**✏️** asks "How many Feather clip A were rejected? Type a number from 0 to 4." Reply with the number. In a
group chat the question names you, and only your reply counts. A number out of range gets "Type a number
from 0 to 4." and the question again.

**Mittens: say how many parts were rejected** comes after someone cleared a plate with **Some
rejected**, one message for each print. It has **Rejects…**, which asks for each part's number in the
same way, without **All rejected** and **Some rejected**. You can also reply to the message with the
number, such as 2: it fills the part asked now. After the last part the numbers are saved as the **Needs
details** page saves them, the question closes, and the message notes who counted, such as "✓ 1
rejected, counted by socks". When two prints on one printer wait for their numbers, each has its own
message, and each message answers its own print. If someone entered the numbers in the app first, the
bot answers "The number of rejects is already entered." and changes nothing.

**Print paused, out of filament**, with **Spool replaced**: press it once the new spool is on and the
print runs again. See [Spools and runouts](spools.md).

**The print went on after a runout. Spool replaced?**, with **Yes** and **No**.

**“Spool replaced” was not recorded**: someone said on the printer's screen that they put on a new spool,
and the manager could not record it. The message says why and links to the printer, where you say which
spool is loaded. It goes to the people on shift.

**Still in manual. Return it to auto?**: someone worked on an idle printer and it switched to manual.
**Back to auto** returns it. The bot sends this to the person who did it, after half an hour with no
print; after a switch on a kiosk, to everyone the printer's notifications reach and to the group chats.

**No print, but a heater or the motors are on**, with **Switch off**.

**Paused for a long time, nozzle still at 220 °C**: the print has been paused longer than the left-on
time, nobody is at the farm, and the nozzle is still hot. The farm never cools it by itself; the
dispatcher decides. The setting **A long pause with a hot nozzle** turns the warning off for the farm, a
model, a profile or one printer.

**The print went on while the farm cooled the nozzle back; the farm heated it again**: the farm had
heated a paused nozzle for someone on the way and was setting it back just as the print went on. It
heats the nozzle to the print's temperature again at once; look at the print.

**tiger turned auto starts off** or **tiger turned auto starts on**: someone switched auto starts (see
[Let the farm start prints](scheduler.md)).
It goes at once to the group chats and to everyone who may switch it, apart from the person who did.
It has no buttons; switching happens in the app.

**Needs a check**, with the reason, such as "after a failed print", or Klipper's own words when it
stopped. Check the printer in the app or on the kiosk; see [Check a printer](checks.md).

**Explain** stands under a message about a stop the farm knows, in Telegram. Press it, and the bot replies
with what happened and what to check, in order. While the farm answers questions with an AI, a stop it does
not know has the button too: the AI answers then, and the reply says so. The button stays for the next person and goes once
nothing in the message is left to do. It needs `printers.view`; see [Ask why a printer stopped](checks.md#ask-why-a-printer-stopped).

**Until when are you staying today?**: up to five times to choose from, **Other time**, **Don't know
yet** and **Don't ask today**. **Are you at the farm? Until when?**, after you cleared a plate while the
farm did not expect you, has **Leaving now** in place of **Don't ask today**. See
[Tell the farm when you are there](presence.md).

After someone presses a button, the buttons go from every copy of the message and it says who did what,
such as "✓ cleared by socks".

In Google Chat the buttons sit on a card under the message's text, each clearing button with an icon
in place of the emoji. **Rejects…** opens a dialog with **All rejected**, **Some rejected**, **Repair,
all rejected** and a drop-down with the count for each part, then **Done**. **Repair, all rejected**
turns it into one dialog with the reasons as checkboxes and a field for a note, then **Done**; a note
counts as Other even when Other is not ticked. Under
"say how many parts were rejected" the dialog has the counts and **Done** alone. **Other
time** under "Until when are you staying today?" opens a dialog where you type the time, such as 20:15.
When the farm refuses a press, such as for a missing permission, the bot says why in a message of its
own.

## In a group chat

Buttons in a Telegram group or a Google Chat space work for anyone who has also linked their own private
chat with the bot: in Google Chat, their direct message with the app. The bot needs that link to know who
pressed, and the button then acts as that person. Without it, the Telegram bot asks you to link your chat
first. The Google Chat bot shows you, and only you, "Connect your Google Chat to the farm" with
**Connect**; if you have never written to the app, it asks you to write to it first and press the button
again.

### Warnings that come together

A group chat gets the warnings of one minute as one message. When Mittens, Socks and eight more printers
on one shelf overheat within that minute, the first warning goes out with a sound and the other nine are
added to the same message, which then starts with "10 notifications:". Adding them makes no sound. In a
day thread this is one reply; without a day thread, one message.

A warning that ends and comes back within ten minutes, such as a sensor on Mittens that flickers, is not
sent again. In a day thread the first reply stays as it is; without a day thread the warning is added to
the message that first told of it. A warning about something new, or one that comes back later, is a new
message.

Private chats work as before: there, only warnings of the same kind within a minute share a message.

## The day thread in a Google Chat space

When the team's space is linked to the farm ([Set up Google](../getting-started/google.md#add-the-bot-to-the-teams-space)),
the bot keeps one thread a day there. Each morning at 07:00 it starts the day's thread with a first
message that it keeps up to date all day. A change shows on it within half a minute, danger to the
hardware at once. Changes to that message make no sound. Top to bottom it shows:

- **When to go**: the next visit, such as "Next visit at 14:00", what to do there ("Luna, Mittens: clear
  the plate · Tiger: load a spool") and who is going, with **I'm going** and **Not going**. When no visit
  is needed, "No need to go to the farm now."
- **Visits today**: the times of the day's visits. The ones that are over are struck through and the next
  one is in bold.
- **Who will be there**: each person's hours and breaks, such as "10:00–15:00, break 12:30–13:00", or
  "not coming today". People who linked their direct message are mentioned by name.
- **Farm now**: the printers by state, as `/status` counts them, and the printers with an error by name.

Under **Who will be there** are buttons that act for whoever presses them: **Staying until…**,
**Coming…**, **Break…**, **Leaving now**, **Not coming today** and **More…**, which holds **Dropping
by…**. A button with "…" opens a small window with a few times and a
field for another, such as 20:15 or 18:00-21:00. Each does what the command of the same name does. The
first message shows the change within the farm's grouping window.

The bot also replies in the thread. With the space's usual settings it sends:

- the visit's call, "Time to go: Mittens, Socks (2 printers)", mentioning the linked people on shift so
  their phones ring, with **I'm going** and **Not going**, edited there as the visit goes on;
- danger to the hardware, such as "Tiger: a stepper driver is overheating", mentioning the people on
  shift;
- a quiet trace of what people said with the buttons, such as "ginger stays until 20:00", with no
  mention.

Ordinary printer notifications with their buttons go to direct messages only, unless the space's
settings add them to the thread. A reply rings the people it mentions and those who follow the thread,
by each person's notification setting for the space. The bot reads nothing else people write in the
space; talk in the thread as before.

A restart of the bot opens no second thread for the same day. If someone deletes the first message, the
bot posts it again in the same thread at the next change.

### Space settings

An admin sets what the space gets. Open **Farm settings**, then **External services**, then **Google**,
and press **Configure** next to the space under **Linked spaces**.

![The settings of the space Cat farm: the day thread switch, when the thread opens, what the first message shows, the replies and whom a danger reply mentions](../../screenshots/en/space-settings.png)

- **Day thread**: turned off, the space gets notifications as a Telegram group does, each with its
  buttons, and the visit messages and reminders.
- **Open the thread**: **At a time**, such as 07:00, or **With the first person on shift**, once the
  first shift of the day begins.
- **The first message shows**: any of the four parts above.
- **The bot replies in the thread with**: any of time to go, danger, who said they come or leave, and
  printer notifications with their buttons.
- **A danger reply mentions**: the people on shift, everyone who comes today, or nobody.
- **Location**: on a farm with several locations, **Every location** or one of them. The space then hears
  about the visits, people and printers of that location only, and news about the whole farm. When no
  space would hear about a location, danger there goes to every space, so somebody sees it. The message
  then starts with the location: "Workshop: Mittens: a stepper driver overheated".

The row of the space says how its thread opens, such as "Linked by whiskers · day thread at 07:00".

## The day thread in a Telegram group

A Telegram group linked to the farm keeps a day thread too. Telegram groups have no threads of their
own, so the thread is one pinned message. Each morning at 07:00 the bot posts the day's message without
a sound, pins it, also without a sound, and unpins the day before's. It shows the same four parts as in
a Google Chat space, keeps them up to date all day without a sound, and people who linked their private
chat with the bot are mentioned by name.

Under the message are **I'm going** and **Not going** for the next visit, and the presence buttons:
**Staying until…**, **Coming…**, **Break…**, **Leaving now**, **Not coming today** and **Dropping
by…**. **Leaving now** and **Not coming today** act at once and say what they noted at the top of
the chat. The others ask for the time in your private chat with the bot, as the command of the same
name does. You need that private chat linked; without it the bot asks you to link it first.

The bot's replies quote the day's message, so a tap on the quote brings you back to it:

- the visit's call, "Time to go: Mittens, Socks (2 printers)", mentioning the linked people on shift so
  their phones ring, with **I'm going** and **Not going**;
- danger to the hardware, such as "Tiger: a stepper driver is overheating", mentioning the people on
  shift;
- a trace of what people said with the buttons, such as "ginger stays until 20:00", sent without a
  sound.

Ordinary printer notifications go to private chats only, unless the group's settings add them. People
talk in the group as before; the bot reads only its commands and buttons.

To pin, the bot must be an admin of the group with the right to pin messages. Without it the day's
message stays where it was posted and everything else works the same.

A restart of the bot posts no second message for the same day. If someone deletes the day's message,
the bot posts it again and pins it at the next change.

The group's settings are the same as a space's above. Open **Farm settings**, then **External
services**, then **Telegram**, and press **Configure** next to the group under **Linked groups**. There
**The pinned message shows** chooses the parts, **The bot replies to it with** the replies, and with
**Day thread** off the group gets every notification as it comes, as before.

## A quiet chat

To stop the messages in a chat without unlinking it, open **Notification settings**, then **My
channels**, and turn off **Send notifications here** under the chat. No new notification, visit reminder or
question goes there until you turn it on again. Commands and the buttons of earlier messages still work.

## Quiet hours in Google Chat

Google Chat cannot send a direct message without a sound, so the Google Chat bot holds what it would have
sent during your [quiet hours](../getting-started/telegram-bot.md#quiet-hours). Danger to the hardware
still comes at once, unless you turned off **Danger to the hardware still rings**. A shelf on **As by
day** comes at once too, and one on **Into the report** waits for the morning report
([Quiet hours and reports](notification-settings.md#quiet-hours-and-reports)).

When your quiet hours end, the bot sends one message with what is still open for you: the notifications
of the night that nobody has dealt with, with their buttons. What someone else closed in the meantime is
left out, and when everything closed, no message comes. For example, Whiskers is quiet from 23:00 to
07:00. Luna finishes at 02:10, Mittens runs out of filament at 03:40 and Tiger's stepper driver
overheats at 04:00. Whiskers gets the Tiger message at 04:00 and, at 07:00, one message with Luna and
Mittens.

Answers to your own commands and presses come at any hour.

## Connect a chat from the bot's button

A bot can offer a **Connect** button instead of asking for a code. The button opens a page of the farm:

1. Sign in, if the browser is not signed in yet. The page comes back after signing in, with Google too.
2. The page names the chat, such as "Google Chat space “Cat farm”". Press **Connect**, or **Cancel** if
   it is not your chat.

![The Connect a chat page naming a Google Chat space, with Connect and Cancel](../../screenshots/en/connect-chat.png)

The chat then gets what you may see, and its buttons act as you, exactly as after a code. The button
works once, for 15 minutes; after that, ask the bot for a new one.

## Next

[Use the kiosk](kiosk.md).
