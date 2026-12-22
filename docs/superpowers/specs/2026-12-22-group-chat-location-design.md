# A group chat hears of its own location: design

Status: built with this document. A backlog item the owner asked for without a design interview; the
decisions below are the author's defaults. It finishes the group setting "Location" (Google spec 8.7) and
takes up "binding group chats to locations", left out of the notifications design (section 15).

## 1. What was wrong

A linked group chat can follow one location. The first message of its day thread, `/status`, the danger
replies in the day thread and the evening report kept to that location. The rest did not:

- `Notifier.push` in `channel-kit` sent every notification to every group, whatever its location. A
  group without a day thread, or with "printer notifications" on in its thread, heard of printers it does
  not look after.
- The visit messages listed every location for every group, so "Time to go" of another location rang there.
- The morning report of a group with a location left out everything without a printer, such as "the farm
  reaches no printer of the location". With a shelf set to "in the report", nobody heard of it at all.

Example. The group "Cattery" follows the location Cattery. A print on Mittens in the Workshop paused, and
the Cattery group got the message.

## 2. The rule

A notification knows the locations it is about. `locationIds` on a notification is a list, or null for
one about the whole farm. The server fills it in when it raises the notification, so a printer that moves
later does not change what was said about it.

| Notification | `locationIds` |
|---|---|
| About a printer | The printer's location |
| `printers_unreachable`, `printers_reachable` | The location |
| A print block on a location, a place or a printer | That location |
| A print block on the whole farm, a clearing hold, the scheduler's switch, everything else about the farm | null |

A group gets a notification when one of these holds:

1. The group follows no location ("Every location"), as before.
2. `locationIds` is null: news about the whole farm concerns every group.
3. The group's location is in `locationIds`.

The shelves, kinds, quiet hours and day thread of the group then decide as before. Private chats do not
change: they follow shifts, not this setting.

## 3. Nothing dangerous reaches nobody

A farm with two locations may have one group, and it may follow the first location. Danger at the second
one would reach no group. So when no group chat of the channel would hear of it, these go to every group
of the channel instead:

- danger to the hardware, by the same list that rings through quiet hours;
- a print block's announcement: its author ticked "Also post in the farm's group chat".

"Would hear" counts the group's switch, permissions, shelves, kinds and day thread replies. A group that
follows the location with danger turned off does not count, and neither does one with notifications off.
A group that gets another location's danger this way gets it at once, even if its quiet hours would put
the shelf into the morning report; then it comes without a sound.

Danger that reaches a group this way names its location first: the group "Cattery" reads "Workshop:
Mittens: a stepper driver overheated". **[owner, 22 December]** So does its line in a message that joins
several, in a reply of the day thread and after an edit. A group that follows the location or every
location, and private chats, read it as before. A print block's announcement gets no name. When the bot
cannot read the name within three seconds, the danger goes out without it.

Each bot looks only at the groups of its own channel. A farm whose Workshop group is in Google Chat and
whose Cattery group is in Telegram therefore hears of danger in the Workshop in both.

Ordinary notifications have no such fallback. They reach the people on shift and the dispatcher in private
chats, and the app.

## 4. What else follows the location

- Visit messages: a group with a location gets those of its location only.
- The morning report of a group: its location's notifications and those of the whole farm.

## 5. Not in this design

- Tying a group to single printers or to several locations.
- A location filter for private chats.
- A notification of an older server, or one stored before this change without a printer, has no
  `locationIds` and goes to every group.
