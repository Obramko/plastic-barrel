# Push notifications from the installed app

Status: the owner asked for it in the backlog of 21 December 2026 and let the session decide the details;
section 10 lists what was decided without him.

A person who installs the web app gets the farm's notifications on that device while the app is closed.
Push is one more channel under **Notification settings > My channels**, next to Telegram and Google Chat,
and follows the same choices: shelves and single kinds, quiet hours, and who is on shift.

Example: a print on Mittens pauses at 14:10. Whiskers is on shift and has the app on their phone, closed.
The phone shows "Mittens" and "Print paused: filament ran out" with a sound; a tap opens Mittens. Socks replaces
the spool at 14:15, the print goes on, and the notification leaves the phone.

## 1. The server sends

The bots are separate processes because each speaks a messenger's protocol. Push has no bot, no chat and no
answers, so the server sends it itself (`api/src/push/`), from the same hooks that feed the event stream:
`notification`, `notificationClosed` and `notificationRepeat`. Texts come from `channel-kit/messages`, so a
push and a chat say the same thing.

Sending never holds up the farm: a hook listener starts the work and returns.

## 2. Devices

One row per browser in `push_devices` (migration 0166): its person, the session it was turned on in, the
browser's push address (`endpoint`, unique), its two public encryption keys, a name such as "Chrome on
Android", when it was turned on and when it last took a push. A person has any number of devices.

- Turning push on needs a signed-in session with `notifications.view`. Kiosks and API tokens cannot.
- The row belongs to a session and goes with it: signing out, "sign out everywhere else", a password reset
  or a block of the user ends pushes on those devices at once. A session that only ran out after 14 days
  keeps its row, so a person who has not opened the app for a while still hears of the farm. The next time
  they sign in on the device, the row moves to the new session.
- The app checks on start: a browser that holds a subscription tells the server its current address and
  keys. When the server does not know it, or knows it as another person's, the app drops the subscription.
- A push service that answers 404 or 410 says the subscription ended: the row goes. Another refusal, such as
  403 for a subscription made with other keys, leaves the row: the app subscribes again the next time it is
  opened (section 3).
- The person sees all their devices and can remove any of them.

The server sends only to the push services of the browsers people use: Google (Chrome, Edge on Android and
other Chromium browsers), Mozilla, Apple and Microsoft. The address comes from the browser of whoever is
signed in, and without the list any person with an account could make the server call an address in its own
network.

## 3. The farm's keys

Web Push asks the sender for a VAPID key pair. The farm makes its own the first time a device needs it and
keeps the pair in `farm_secrets` (`push_vapid_keys`), encrypted with `PB_SECRET_KEY` like its other secrets.
Nobody sets anything up. The API gives out the public key only.

The contact the standard asks for is the project's page on GitHub. The farm's own address and people's
emails are not sent.

A backup carries the pair with the farm's other secrets, so a restored farm keeps its devices. When the
public key does change, each device subscribes again the next time its person opens the app.

## 4. What is sent

The payload is encrypted by the farm for the one browser (RFC 8291). The push service of the browser's
vendor passes it on and cannot read it; it does see the server's address, the device, the time and the size.

The payload holds the title (the printer) and the line to show, the notification's id, the page a tap opens, the language and whether to
make a sound. The line names the printer and what happened. It leaves out names of people, notes, file names
and Klipper's own words: those are a tap away in the app.

## 5. Who gets what

A push follows the rules of a private chat:

- the notification's recipients and the people on shift (`recipientIds`, `privateChatIds`,
  `toPrivateChats`);
- `notifications.view`, read again before each send; a clearing hold also reaches people with
  `printers.operate`;
- the shelf and kind choices for push: new settings `notifyNowPush`, `notifyVisitPush`,
  `notifyDispatcherPush` with the defaults of the other channels, and `push` as a channel in `notifyKinds`;
- quiet hours: as by day, silent, or into the report. The report itself goes to chats only, so on push such
  a notification waits in the app;
- `deliverAt`, and one repeat of a Now notification still open after 15 minutes;
- nothing from the log shelf, so admin notices stay in the app.

**Time to go.** The call to a visit is a message of its own in chats. A push says it too: "Time to go" with
the printers, once per call and person, when the farm calls that person. It goes away when someone else
answers or the visit is done. Planned visits, greetings, reports and questions stay in chats, where a message
can be edited and answered.

Several printers with the same trouble within a minute ring once; the rest come without a sound. The same
goes for a failed print and the check that follows it on one printer.

## 6. Closing

When a notification closes, the farm sends the devices that show it a small push that takes it away.
A browser wants every push to show something. So when nothing else of the app is on the screen, the worker
puts the line back without a sound, marked "✓ print resumed", and the next push clears it.

- A person who swiped a notification away or tapped it is not sent its closing: the worker tells the server
  which notifications left the screen.
- Safari ends the subscription of an app that gets pushes without showing them, so Apple devices get no
  closing pushes. There, and everywhere else, opening the app takes away what closed or was read.
- A notification read in the app leaves the person's other devices the same way, marked "✓ Notifications
  read".
- What a push was sent for is kept in the record of sent messages (`channel_messages`, channel `push`, the
  device as its address), so closings work after a restart and a call is not told twice.

`closedMessages` stays a setting of chats: there a line is history, on a phone's screen it is an alarm.

## 7. A tap

| Notification | Page |
|---|---|
| about a printer | the printer, or the notification list for a person who cannot see printers |
| a one-off file that waits | **Print once** on Plates |
| Time to go | the farm |
| anything else | the notification list |

An open window of the app comes to the front and goes to the page by its own router, so nothing typed is
lost. A window that does not answer within a second is loaded at the page. Without a window one opens.

## 8. The settings page

**My channels** starts with **Push notifications**. It shows one of:

| Situation | What the person sees |
|---|---|
| can be turned on | **Turn on push on this device** |
| on | the devices, this one marked, each with **Remove** |
| a page without HTTPS | that browsers allow push over HTTPS only, and the farm's HTTPS address when it is set |
| iPhone or iPad, in the browser | how to add the app to the Home Screen and open it from there |
| notifications refused in the browser | where to allow them |
| a browser without push | that this browser has none |

Turning it on sends a first push, "Notifications are on for this device", so the person sees that the whole
way works. If the push service did not take it, the page says so and the device is not kept.

The routing tables get a **Push** column: for a person once they have a device, for the farm's defaults
always. Group chats and the reports of quiet hours stay with the messengers.

## 9. The service worker

`sw.js` gains `push`, `notificationclick`, `notificationclose` and `pushsubscriptionchange`. Its cache, its install and the way a new
build replaces it do not change, and it still never answers `/api`. The reload on a new build works through
the event stream and the router; a tap that navigates by the router picks a new build up as any navigation
does.

## 10. Decided without the owner

- The server sends, not a fourth process.
- "Time to go" comes as a push whatever the Visit shelf says, as in chats.
- Notifications always leave the screen when they close, whatever `closedMessages` says.
- Signing out turns push off on that device, and it has to be turned on again.
- No buttons ("I'm going", "Cleared") in a push for now: a tap opens the page that has them.
- Notifications are not collected into one push; the phone groups them by app itself.
- Morning and evening reports do not come as pushes.
- Reading a notification on one device takes it off the person's others.
- The same trouble on several printers within a minute rings once.
- The server sends only to the push services of Google, Mozilla, Apple and Microsoft.
