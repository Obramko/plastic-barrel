# Favicon badge: design

Status: designed with the owner on 2026-10-29, built (plan: `docs/superpowers/plans/done/2026-10-30-favicon-badge.md`). It is in the backlog as {12.4z} of the main
design (`2026-10-25-farm-manager-design.md`).

The farm is usually open in a tab that nobody is looking at. This design puts a small coloured dot on the
tab's icon, and a word in its title, so that from another tab a person can tell whether to go to the
printers. It answers one question: go, or not yet.

Values the owner did not rule on are marked **[default]** and listed in section 8.

## 1. What it is

- A dot in the lower right corner of the barrel icon in the browser tab.
- Four levels, from quiet to urgent. The highest one that applies wins.
- For the two urgent levels the tab title also gets a short word in front, for people who do not tell
  the colours apart and for tabs so narrow that only the icon shows.
- It is not a counter. A number says how much; this says what to do. The unread count of notifications
  stays where it is, on the Notifications link (spec 4.8.1a).

## 2. The levels

| Level | When | Dot | Title |
|---|---|---|---|
| Quiet | Nobody has to go: no printer waits, or none is ready yet | none | `plastic-barrel` |
| Can go | The visit's can-go time has come, the should-go time has not (2.1.8) | green, steady | `plastic-barrel` |
| Time to go | The visit's should-go time has come (2.1.8, 4.8.6) | orange, steady | `● Пора · plastic-barrel` |
| Trouble | A printer in service is in the `error` state | red, steady | `▲ Біда · plastic-barrel` |

Example. Mittens finished her print and the plate is cold, while Whiskers, Socks and Tiger print for
another hour. The farm allows one idle printer, so nobody is called yet: the dot is green. When Socks
and Tiger finish too, the should-go time arrives and the dot turns orange. If Whiskers then stops with
a Klipper error, the dot turns red, even if the visit were not due: a printer in error will not wait for
a round.

Rules:

- The levels come from the same data as the overview: the printers, and the next visit worked out with
  the viewer's own tolerance, interval and idle allowance (2.1.8). The badge never invents a time of its
  own, and it adds no server endpoint.
- A latched check (the "Check" group of 4.1.9) is not Trouble. It counts toward the visit like any other
  printer that needs a person; only an `error` state is Trouble.
- A printer out of service calls nobody (4.1.9), so it never raises a level.
- Trouble does not wait for the visit schedule. **[default]**
- The level changes as soon as the event stream says so, and when the should-go time passes by the clock;
  a tab in the background keeps both working. The page reads time through the app's `Clock`, as everything
  else does.

## 3. Colours

The dot uses the colours that already mean the same thing in the app:

| Level | Colour | Token |
|---|---|---|
| Can go | `#5ec796` | `--color-done` |
| Time to go | `#f29452` | `--color-check` |
| Trouble | `#f27474` | `--color-err` |

A favicon cannot read CSS variables, so the three values are constants next to the code that draws the
icon, and a test compares them with `tokens.css`. The brass of the logo layers is not used for a level:
it is too close to the logo itself.

## 4. How it looks

- The dot sits at the lower right of the 64 × 64 icon: centre (47, 47), radius 14, with a 4-unit ring in
  the icon's own background `#181A1F`, so it reads on light and dark tab strips. At 16 pixels it is about
  7 pixels wide. **[default]**
- The dot is still at every level and fully opaque. It does not pulse or fade. The owner tried a pulse on
  a real tab on 2026-10-30: a tab icon is redrawn only a few times a second, and the half-transparent
  frames were barely visible, so the animation was dropped. The colour and the title word carry the
  level. The Animations setting does not affect the badge.
- The page draws the icon itself (a canvas, set as a PNG data URL) and redraws it only when the level
  changes. The server's content security policy must allow `data:` images for this.
- The static `favicon.svg`, the touch icon and the manifest icons stay as they are. The badge does not
  touch the installed-app icon. **[default]**

Mockup: the four levels, large and at tab size, were shown to the owner in the session on 2026-10-29. The
drawing above is the spec; no image is kept in the repository.

## 5. The setting

- `tabBadge`, on or off, with a farm value and a personal override (9.4a), on the Personalisation tab.
  It is on by default. Off removes the dot and the title word.
- Next to it, a collapsible "What is this icon?" explains the dot: it shows the four levels with a small
  picture of each, what each means, and one example in cats ("Mittens waits for her plate: green until
  it is time, then orange").
- Someone without `printers.view` sees neither the dot nor the setting (section 6).

## 6. Who sees it

- **No `printers.view`:** nothing. No dot, no title change, no setting. Such a person never sees "Time to
  go" on the overview, so the tab must not mirror it.
- **Kiosks and display boards:** nothing, and the kiosk's settings do not mention it. A kiosk runs full
  screen with no tabs, and the state is already on its screen.
- **Not signed in:** the plain icon and title.
- **A page open in two tabs:** each tab shows the same level; nothing is shared between them.

## 7. Out of scope

- A count of printers or of unread notifications on the icon.
- The Badging API for the icon of an installed app (`navigator.setAppBadge`). It could mirror the same
  level later; it needs its own look at what platforms draw.
- Sound, desktop notifications and bot messages. The bot already reminds people at the should-go time
  (4.8.6).
- Per-level colours or thresholds in the settings.

## 8. Defaults chosen by the designer

The owner ruled on: the dot instead of a count, the four levels and their colours, the title word with
"Пора" instead of "Пора йти", the setting with a farm and a personal value and its explanation, nothing
for people without `printers.view`, and nothing on kiosks. Everything marked **[default]**:

1. Trouble shows at once, whatever the visit schedule says.
2. Only the `error` state is Trouble; a latched check is not.
3. The dot's size and place: centre (47, 47), radius 14, ring of 4 in `#181A1F`.
4. No animation: the dot is still and fully opaque at every level (owner's decision, 2026-10-30, after
   seeing a pulse on a real tab).
5. The installed-app icon, the touch icon and the manifest icons do not get the badge.
6. The English words are "Time to go" and "Trouble"; the Ukrainian ones are "Пора" and "Біда". The glyph
   in front of the word is `●` for Time to go and `▲` for Trouble.
7. The explanation sits in a collapsible block under the setting.

## 9. Strings

| Where | English | Ukrainian |
|---|---|---|
| Title, Time to go | `● Time to go · plastic-barrel` | `● Пора · plastic-barrel` |
| Title, Trouble | `▲ Trouble · plastic-barrel` | `▲ Біда · plastic-barrel` |
| Setting | Badge on the tab icon | Індикатор на іконці вкладки |
| Setting hint | Shows a dot on the tab icon when the farm needs you. | Показує крапку на іконці вкладки, коли ферма на вас чекає. |
| Collapsible | What is this icon? | Що це за значок? |
| Level, Quiet | Nothing to do | Тихо |
| Level, Can go | Can go | Можна йти |
| Level, Time to go | Time to go | Пора |
| Level, Trouble | Trouble | Біда |

The Ukrainian interface uses the formal "ви" (the setting hint above follows it).
