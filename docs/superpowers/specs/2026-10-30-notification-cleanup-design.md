# Notification cleanup: design

Status: designed with the owner on 2026-10-30, built from `docs/superpowers/plans/done/2026-10-31-notification-cleanup.md`; its rulings R1 to R11 settle what this design left open. It is in the backlog as {12.4ad} of the main
design (`2026-10-25-farm-manager-design.md`).

Two small changes to notifications (spec 4.8):

1. Notifications that describe a state close by themselves when the state ends.
2. The grouping window becomes a setting for every channel, with a personal level.

Values the owner did not rule on are marked **[default]** and listed in section 4.

## 1. Notifications that close

### 1.1 The problem

"Print finished, clear the plate" stays in the centre after the plate was cleared or a new print started
on that printer. It still counts in the badge and still sits in the unread list. It no longer asks
anything of anyone.

### 1.2 Closing, not deleting

A notification can be closed. A closed notification:

- stays in the history, shown dimmed with the reason ("Closed: plate cleared");
- stops counting in the unread badge for everyone, including people who never opened it;
- leaves the "unread first" part of the list and sits in the history by day;
- cannot be reopened.

Deleting stays as it is: someone with `notifications.manage` deletes every notification for everyone
(4.8.1a). Deleting a notification does not delete any record that a print happened. Print history is a
separate thing (section 3).

### 1.3 Which notifications close, and when

A notification about a state closes when that state ends. A notification about something that already
happened never closes.

| Kind | Closes when | Reason |
|---|---|---|
| `print_finished`, `print_failed`, `print_cancelled` | the plate is cleared, or a new print starts on that printer | `plate_cleared`, `print_started` |
| `needs_check` | the printer is marked checked, or the check is otherwise lifted | `checked` |
| `printer_offline` | the printer is online again | `online` |
| `printer_warning` | the warning is gone | `warning_cleared` |
| `print_paused` (main design 4.8.7) | the print resumes, or the job ends | `resumed`, `print_ended` |
| `clearing_hold_set`, `clearing_hold_changed` | the hold ends | `hold_ended` |
| `print_block_set`, `print_block_changed` | the block is lifted or runs out | `block_ended` |
| `print_start_failed` (M2b design 9) | a print starts on that printer | `print_started` |
| `repeat_not_started` (M2c design 6) | a print starts on that printer | `print_started` |
| `upload_waiting` (M2b design 9) | the upload is confirmed or discarded | `upload_decided` |
| `plate_version_added` (M2b design 9) | someone with `files.confirm` opens the plate's page | `version_seen` |
| `distribution_failed` (M2b design 9) | a retry leaves no printer of the distribution failed | `retried` |
| `printer_online`, `clearing_hold_ended`, `print_block_lifted`, `catalog_rate_limited` | never | |

The `print_start_failed` and `upload_waiting` rows were added on 2026-11-10: both stayed open after
they were settled, and a channel then sent them as news.

The `repeat_not_started` row was added on 2026-11-11 for the same reason. A repeat refused at 09:40, a
person started the print by hand at 09:42, and a chat that groups notices over ten minutes still sent
"the repeat did not start" after the print was running.

The `plate_version_added` and `distribution_failed` rows were added on 2026-11-14 (notifications
design, section 9). M2b says nothing about when a version made by itself is done with, so looking at
its plate counts. A retry closes the failure even before the file arrives: if it fails again, that is
a new notification.

Example. Whiskers finishes at 10:00 and Socks at 10:05. Someone clears Whiskers at 10:20. Whiskers'
notification closes; Socks' stays open and unread. A new print starting on a plate that waited counts as
cleared (4.2.12), so it closes the notification the same way.

### 1.4 Telegram

Closing changes nothing in a chat by default:

- A line that has not been sent yet, because it still waits in the grouping window, is dropped when its
  notification closes. If Whiskers is cleared 20 seconds after finishing, a 30-second window sends a
  message about Socks only. A message left with no lines is not sent.
- A message that is already sent is left alone.

The setting `closedMessages` (farm value and personal override, default `leave`) chooses what a channel
does with messages it already sent:

- `leave`: nothing.
- `mark`: the channel edits the sent message and adds "✓ plate cleared" to the closed line, and removes
  its buttons.
- `remove` (added for {12.4af} on 2026-12-05): the closed line leaves the message, and a message with
  every line closed is deleted, on every shelf, Now included; the owner of the farm decides. A message
  that carries nothing to close ("back online", free printers, a trace of a button, a visit that is
  over, a farewell, an answer to a command) is deleted 24 hours after it was sent. A message stays
  while a notification in it is open and of a kind that closes, while its visit is current, and while
  it is the newest head of a day thread. Telegram lets a bot delete its own messages for 48 hours;
  older ones stay.

Example of `remove`. At 10:00 the group gets "Whiskers, Socks: print finished". Whiskers is cleared at
10:20 and the message shows Socks only; Socks is cleared at 10:40 and the message is gone. "Tiger: back
online" from 09:00 goes at 09:00 the next day.

Telegram and Google Chat implement all three. The setting is general, so another channel applies it in
its own way. The plan is `docs/superpowers/plans/2026-12-05-sent-message-rules.md`.

## 2. One grouping window for every channel

### 2.1 What changes

`telegramGroupS` is a farm setting that only Telegram reads. It becomes `notificationGroupS`:

- a setting for every channel, 0 to 600 seconds, 30 by default, 0 meaning no grouping;
- a farm value and a personal override, with the settings levels of ADR 0013;
- stored farm values move over from the old key in a migration, and the old key is gone from the
  settings, the API and the generated client.

### 2.2 Whose value applies

The rule is the one visit reminders already use (4.8.6): a chat that belongs to one person uses that
person's settings; a chat shared by many uses the farm's.

Example. The farm value is 30 seconds. Snowball set 120 seconds for herself. Mittens and Tiger finish 90
seconds apart. Snowball's private chat gets one message about both after 120 seconds. The group chat gets
two messages, 30 seconds after each. A mobile app signed in as Snowball uses her 120 seconds.

The server resolves the value, so a channel does not need to know the levels. The channel-links list
(`GET /api/channel-links`) gives each link its effective `groupS`: the linked user's effective value for
a private chat, the farm value for a group chat. A future mobile app and any other channel read the same
field.

### 2.3 Where it shows

- Farm settings: the field loses "Telegram" from its name and keeps its levels hint.
- The Notifications tab of the account page: the personal value, next to the linked chats (4.8.4b).
- `CONTRIBUTING.md` and the warning for the old `PB_TELEGRAM_GROUP_S` variable name the new key.

The in-app notification centre does not group by time. It lists every notification (4.8.1a).

## 3. Print history (backlog only)

The owner asked for this to be tracked separately, since notifications are not the record of what
printed. It is {12.4ae} in the backlog: a print history, an import of Moonraker's job history where a
printer has it, the hours each printer has worked, and statistics on top (the existing {12.4k} grows
from this).

## 4. [default] values

| What | Value |
|---|---|
| Name of the closing reasons | `plate_cleared`, `print_started`, `checked`, `online`, `warning_cleared`, `hold_ended`, `block_ended` |
| Closed notification shape | `closedAt` and `closedReason` on the notification; the API and the event stream carry them |
| How channels learn of a closing | a `notification_closed` event with the notification id on the event stream |
| A restart | on start the manager closes every open notification whose state no longer holds, so a state that ended while it was off does not leave a stale one |
| A printer taken out of service or deleted | its open notifications close with reason `printer_removed`; on a printer out of service the left-on warning stays open until the warning closes (main spec 4.13.6) |
| A new print started outside the manager | closes the print notifications the same way as one the manager started |
| `closedMessages` | values `leave`, `mark` and `remove`; default `leave`; scopes farm and user |
| New key | `notificationGroupS`, range 0 to 600, default 30, scopes farm and user |
| Round-ready grouping (4.8.5) | unchanged; it uses the window the same way |
| Clearing hold announcements | still sent at once, outside the window |
| Old `PB_TELEGRAM_GROUP_S` warning | kept, now pointing at `notificationGroupS` |
