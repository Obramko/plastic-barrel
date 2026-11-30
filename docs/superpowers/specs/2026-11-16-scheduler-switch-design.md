# The scheduler switch on the farm page: design

Revised on 23 November 2026 by `2026-11-23-scheduler-rethink-design.md` and ADR 0021: the switch
chooses between Off and a scheduler, and shadow mode goes.

Status: designed with the owner on 2026-11-16 (backlog F176). Not built. It puts the scheduler's mode on
the farm page as a switch with two positions, gives that switch a permission of its own, records who
switched, and marks on every printer who starts its next print. The modes themselves are those of the
scheduler design (`2026-10-28-scheduler-design.md`, "the scheduler design" below) as the M3 plan built
them (`docs/superpowers/plans/done/2026-10-30-m3-scheduler.md`, Task 7.3).

Decisions the owner made are marked **[owner]**. Values he did not rule on are marked **[default]** and
listed in section 12.

## 1. The problem

{1.1} The farm has two kinds of mode. Each printer is in auto, manual or out of service. The scheduler
is off, in shadow mode or on, and that choice sits in Farm settings, Scheduler, Mode, behind the
permission to change every farm setting.

{1.2} On 16 November 2026 the farm ran with the scheduler on for the first time. The owner disliked
its starts and wanted to stop them at once. He had to find the setting to do it, and an operator on a
shift could not have done it at all.

{1.3} The farm page shows nothing of the scheduler's mode. A person at the printers cannot tell whether
Luna will start its next plate by itself or wait for someone to press Print.

## 2. Two positions

{2.1} The switch changes the farm setting `schedulerMode`, and nothing else. It does not touch any
printer's mode, and there is no second farm flag beside the setting. **[owner]**

{2.2} It has two positions, named after what the farm does. **[owner]**

| Position | Setting | What the farm does |
|---|---|---|
| Auto | `on` | Heats the bed and starts the next plate by itself on every printer in auto. |
| Shadow | `shadow` | Decides and shows the next plate for every printer in auto, and starts nothing. A person starts each print. |

{2.3} The third mode, `off`, stays in the settings only. While the scheduler is off, the farm page shows
no switch and no mode mark on any printer (section 6). **[owner]**

{2.4} The stored values keep their names (`off`, `shadow`, `on`). The screens say Off, Shadow and Auto;
"On" is no longer used for the scheduler. **[default]**

## 3. What a switch does

{3.1} To Shadow. **[owner]**

- A print that runs goes on. The scheduler never stops a print (scheduler design 1.4).
- A start the farm has begun but not handed to the printer stops: the bed it was heating is switched
  off and the start is withdrawn. A print the printer already took goes on.
- The plate chosen for each printer stays as its next plate, and its page and tile keep showing it.

Example. At 21:50 the farm begins to heat Mittens for a plate of three laser mice that would start at
21:58. At 21:52 Bob switches to Shadow. Mittens cools down and shows "Next: laser mouse ×3" with a Print
button. Luna, 72 % into a wand handle, prints on.

{3.2} To Auto. Every plate whose pre-heat time has come starts at once, within the power budget
(scheduler design, section 7). A start that waits for a person's confirmation still waits.
**[default]**

{3.3} Switching to Auto asks first (5.6). Switching to Shadow takes effect on the press, with no
question. **[owner]**

{3.4} A request for the position already in force changes nothing and records nothing.

## 4. Who may switch

{4.1} A new permission, `scheduler.mode`, allows switching between Auto and Shadow. The built-in roles
`admin` and `operator` hold it by default. **[owner]**

{4.2} A kiosk never holds it. A touch screen at the farm and a display board show the mode and cannot
change it. **[owner]**

{4.3} Turning the scheduler off, and turning it on from off, stays a farm setting behind
`settings.manage`. While the scheduler is off, a person with `scheduler.mode` alone cannot start it.
**[default]**

{4.4} An API token with `scheduler.mode` may switch like its owner. **[default]**

## 5. The switch on the farm page

{5.1} The switch is a segmented control labelled "Scheduler" with the options "Auto" and "Shadow", each
with its icon (`Automatic`, `Shadow`). **[owner]** The owner chose it over a button with a menu: both
positions stay visible and a switch takes one press.

{5.2} On a computer it stands in the page header, to the left of "Walk-through". On a phone it takes a
row of its own under the summary line and fills the width.

{5.3} A caption under it says since when the mode holds and who set it: "since 19:30, Bob". A change
made today shows the time, an older one the date and the time. On a phone in Shadow the caption adds
what the mode means: "The farm suggests plates and starts none." A farm with no recorded change, such
as one whose mode was set before this was built, has no caption. **[default]**

{5.4} A person without `scheduler.mode`, a kiosk and a board see one line in place of the control: the
mode's icon, "Scheduler: Shadow" and the caption. **[owner]** On the kiosk it stands on the overview,
by the counts. **[default]**

{5.5} With the scheduler off the page shows none of this (2.3).

{5.6} Pressing "Auto" opens a confirmation. **[owner]**

- Title: "Switch the scheduler to Auto?"
- Text: "The farm will heat beds and start the next plate by itself on every printer in Auto."
- Under it, the starts that are due: "Starts at once:" and a line per printer with its plate, such as
  "Mittens: laser mouse ×3". With none: "Nothing is due to start right now." **[default]**
- Buttons: "Switch to Auto", the main one, and "Cancel".

The list comes from the decisions the page already holds: the starts whose pre-heat time has come, on
printers that are ready, without those that wait for a confirmation. It tells the person what to
expect. The decision run after the switch decides what really starts, so a list may be a plate off when
something changed in between.

{5.7} States. While a switch is saved the control shows work in progress and ignores presses. A refused
switch shows the server's reason in an `Alert` next to the control, and the control goes back to the
mode in force. A page that cannot read the mode shows no control and no line, as with the scheduler
off; the rest of the farm page works.

{5.8} Every open page, kiosk and board shows a new mode within a few seconds, without a reload.

{5.9} The switch is the farm's. A tag filter on the farm page does not narrow it.

## 6. The mode mark on a printer

{6.1} Every printer on the farm page carries a small mark that answers one question: who starts the
next print here. **[owner]**

| Scheduler | Printer | Mark | Icon | Colour | Words |
|---|---|---|---|---|---|
| Auto | auto | auto | `Automatic` | `done` | "Auto: the farm starts prints here by itself" |
| Shadow | auto | shadow | `Shadow` | `muted` | "Shadow: the farm suggests a plate, a person starts it" |
| Auto or Shadow | manual | manual | `Tools` | `check` | "Manual: the scheduler leaves this printer alone" |
| Auto or Shadow | out of service | none | | | |
| Off | any | none | | | |

{6.2} The colours are the owner's choice from three drawn variants. **[owner]** Green also marks
"Finished, clear the plate" and orange "Needs a check". The mark stands at the right end of the name
line and the state keeps its own line with its own icon, so the place tells them apart. The style guide
records the mark.

{6.3} The mark has no room for a word. Its words are its tooltip and its text for screen readers, as
the style guide asks of a mark without room.

{6.4} It shows in every display style of the farm page (cards, large and small cards, the tables), on
the kiosk and the board, and on a walk-through slide, since they draw the same tile. **[default]**

{6.5} The mark tells the mode, and the state line tells why a printer waits. A printer in auto that
needs a check keeps the auto mark. **[default]**

{6.6} The manual mark exists today as a muted `Tools` icon. With the scheduler off it now disappears
with the other marks; the printer's own page still shows its mode. **[owner]**

Example. The scheduler is in Auto. Luna, Mittens and Smudge carry the green auto mark and Tiger, which
Ann put in manual to level its bed, the orange one. Bob switches to Shadow: the marks of Luna, Mittens
and Smudge turn into the grey shadow mark at once, and Tiger keeps its own.

## 7. History and the notification

{7.1} Every change of the mode is recorded: when, who, from which mode and to which. That includes a
change made in the settings and one to or from `off`. The rows are kept for good. **[owner]**

{7.2} The caption of 5.3 reads the latest row. Farm settings, Scheduler, Mode lists the last 20 under
the choice, newest first: "16 Nov 19:30 · Bob · Auto → Shadow". **[default]**

{7.3} Every change sends a farm notification, `scheduler_mode_changed`, that names who did it.
**[owner]**

- To Shadow: "Bob switched the scheduler to Shadow: the farm suggests plates and starts none."
- To Auto: "Ann switched the scheduler to Auto: the farm starts prints by itself."
- To off: "Ann switched the scheduler off."

{7.4} It goes to the group chats and to every person who holds `scheduler.mode`, apart from the one
who switched. **[owner]** for the audience, **[default]** for leaving the switcher out. The chat bot
sends it at once, outside the grouping window, as it does for a clearing hold; quiet hours apply as for
any farm notification. **[default]**

{7.5} A newer change closes the notification of the older one. **[default]**

## 8. The chat bot

{8.1} `/status` opens with the mode, "Scheduler: Auto" or "Scheduler: Shadow", in private chats and in
groups. With the scheduler off the line is left out. **[owner]**

{8.2} The bot has no command and no button that switches. Switching happens in the app. **[owner]**

## 9. The settings page

{9.1} Farm settings, Scheduler, Mode keeps the choice of three, now worded Off, Shadow and Auto, behind
`settings.manage`.

{9.2} Saving a change to Auto there asks the confirmation of 5.6. **[default]**

{9.3} A change made there is recorded and announced like one from the farm page (7.1, 7.3).

## 10. The API and what is stored

{10.1} `PUT /api/scheduler/mode` with `{ "mode": "on" | "shadow" }` needs `scheduler.mode` and is closed
to kiosks. It answers once the decision run that saw the change is over, so a start that was heating is
already withdrawn. With the scheduler off it refuses with 409 `scheduler_off`.

{10.2} `GET /api/scheduler/mode` gives the mode, when it last changed and who changed it. It needs
`printers.view` and is open to kiosks.

{10.3} `GET /api/scheduler/mode-changes` lists the recorded changes, newest first, with a limit. It
needs `printers.view`. **[default]**

{10.4} `PUT /api/settings/farm` keeps accepting `schedulerMode`; a change of it there is recorded and
announced by the same code.

{10.5} The event stream carries a `scheduler_mode` event with the new state (5.8).

{10.6} A new table, `scheduler_mode_changes`, holds one row per change: the mode before, the mode after,
the person's id and their name at the time, and when. The name is kept for when the account is gone,
as a clearing hold keeps it.

## 11. Words

| English | Ukrainian |
|---|---|
| Scheduler | Планувальник |
| Auto | Авто |
| Shadow | Тіньовий |
| Off | Вимкнено |
| since 19:30, Bob | з 19:30, Bob |
| The farm suggests plates and starts none. | Ферма підказує плити, але сама не стартує. |
| Scheduler: Shadow | Планувальник: Тіньовий |
| Switch the scheduler to Auto? | Перемкнути планувальник в «Авто»? |
| The farm will heat beds and start the next plate by itself on every printer in Auto. | Ферма сама грітиме столи й стартуватиме наступну плиту на кожному принтері в режимі «Авто». |
| Starts at once: | Одразу стартують: |
| Nothing is due to start right now. | Зараз жодна плита не чекає старту. |
| Switch to Auto | Перемкнути в «Авто» |
| Auto: the farm starts prints here by itself | Авто: ферма сама стартує друк на цьому принтері |
| Shadow: the farm suggests a plate, a person starts it | Тіньовий: ферма підказує плиту, стартує людина |
| Manual: the scheduler leaves this printer alone | Вручну: планувальник не чіпає цей принтер |
| Switch the scheduler (the permission) | Перемикати планувальник |
| Bob switched the scheduler to Shadow: the farm suggests plates and starts none. | Bob перемкнув планувальник у «Тіньовий»: ферма підказує плити, але сама не стартує. |
| Ann switched the scheduler to Auto: the farm starts prints by itself. | Ann перемкнула планувальник в «Авто»: ферма сама стартує друк. |
| Ann switched the scheduler off. | Ann вимкнула планувальник. |

The Ukrainian notification does not know a person's gender; the builder words it so that it needs
none, for example «Планувальник перемкнуто в «Авто» (Ann): …».

## 12. Values the owner did not rule on

- 2.4: the wording Off, Shadow, Auto in place of Off, Shadow mode, On.
- 3.2: due plates start at once on a switch to Auto.
- 4.3, 4.4: `off` stays behind `settings.manage`; API tokens may switch.
- 5.3, 5.4: the caption's form and the place of the line on a kiosk.
- 5.6: the list of due starts in the confirmation.
- 6.4, 6.5: the mark in every display style, and the auto mark on a printer that needs a check.
- 7.2, 7.4, 7.5: the list of 20 in the settings, the switcher left out of the audience, sending at
  once, and closing the older notification.
- 9.2: the confirmation in the settings.
- 10.3: the permission of the history route.
- No reminder about a farm left in Shadow. The owner keeps the farm in Shadow for days at a time, and
  the caption and the notification say who did it.

## 13. What changes elsewhere

- Scheduler design, section 13 (13.3, added with this design): `scheduler.mode`.
- `docs/api/permissions.md` and `docs/api/errors.md`: the permission and `scheduler_off`.
- `docs/design/style-guide.md`: the mode mark with its three looks, in "Icons".
- User documentation: the words "Scheduler" and "Mode" in the overview, the farm page in "Your day",
  `/status` in the chat bot page, and the shots of the farm page.

## 14. Not in this design

- A switch with an end time, such as "Shadow until 08:00".
- Switching from the chat bot.
- A switch for one location or one group of printers.
- A switch that moves every printer to manual. The owner weighed it and chose the scheduler's mode:
  moving the printers back to auto would also return a printer someone had set to manual on purpose.
