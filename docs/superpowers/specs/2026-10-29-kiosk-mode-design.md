# Kiosk mode: design

Status: designed with the owner on 2026-10-29 and built in November 2026; section 4.16 of the main
design (`2026-10-25-farm-manager-design.md`) holds what was built, and the plan's "Departures from the
plan" says where it differs from this design. The implementation plan is
`docs/superpowers/plans/done/2026-10-29-kiosk-mode.md`.

A kiosk is a shared screen at the farm: a small touch screen, a tablet or a phone on a stand, or a monitor
or TV that only shows the farm. It signs in once, without a keyboard, and stays signed in. It shows the
farm and lets people at the printers do their work there, and nothing else.

Mockups are in `docs/design/kiosk/` (English screenshots). Kiosk frames are 1280 × 800 at the kiosk
size 150 %: the content is laid out at 853 × 533 and scaled, which is what a root font size of 150 %
does to our rem tokens. The display board frame is 1920 × 1080 at 150 %. Admin frames are the normal app
at 100 %. `logo-animation.html` in the same folder is the logo animation.

Values the owner did not rule on are marked **[default]** and listed in section 14.

## The choice

- **A kiosk is a user with a kiosk flag,** made and managed on a new farm settings tab, "Kiosks". It
  works with its roles, cut to the permissions a kiosk may hold.
- **There are two kinds of kiosk:** a touch screen with big buttons, and a display board for a monitor
  or a TV with nothing to press.
- **A screen signs in without a keyboard.** The sign-in page has a "Kiosk mode" button that opens a
  connect screen. On it, an administrator either scans a QR code with a phone or gets an 8-digit code
  in the settings and types it on an on-screen keypad. There is no separate address for kiosks.
- **A kiosk session lasts long and renews itself:** 14 days without contact by default, set at the farm
  and per kiosk.
- **New permission `kiosks.manage`.** It goes to `admin` by default, and a farm owner may give it to any
  role.
- **A built-in role `kiosk`** (see printers, work with printers, read notifications) is installed by
  default, and a new kiosk gets it.
- **The touch screen has no sidebar.** A bottom bar switches between Overview, Printers and
  Notifications. The farm page is split into an overview and a printers page.
- **Kiosk settings** (size, display style, screen saver, keep the screen on, back to the overview,
  session length) have a farm value and a per-kiosk value.
- **A screen saver** shows a big animated logo. The first touch only wakes the screen.
- **The logo is animated everywhere:** on the sign-in page, in the sidebar, and in the screen saver. A
  setting turns animations off.
- **Per kiosk, the places and printers it shows** can be chosen. By default it shows all of them.

## 1. A kiosk and its permissions

- A kiosk is a row in `users` with `kiosk = true`. It has a name ("Farm screen") and roles like any
  user, and **no password**: nobody can sign in as a kiosk with a username and password.
- **Kiosks are made, edited and deleted only on Farm settings → Kiosks.** The Access page does not list
  them. Instead it shows one line under the users: "Kiosks: 2. They are managed in Farm settings →
  Kiosks." **[default]**
- **Each permission declares whether a kiosk may hold it.** A kiosk's permissions are its roles'
  permissions limited to those. Today a kiosk may hold `printers.view`, `printers.operate` and
  `notifications.view`. A later permission, for example one for printer control (backlog), declares
  whether a kiosk may hold it. **A kiosk can never hold an `is_admin` role** (owner ruling, 2026-10-30).
  The kiosk dialog does not list such roles, and the server answers `400 admin_role_protected` when a
  kiosk is created with one or its roles are changed to include one. Every other role is cut to the
  permissions a kiosk may hold.
- **A display board holds `printers.view` only,** whatever its roles. **[default]** It shows no
  notifications and has no buttons.
- **Both kinds light the camera they show** without holding `lights.use`: the camera lease routes take
  `printers.view` from a kiosk, for the printers it shows, and its lease has no idle limit. A kiosk does
  not set a light's mode (main design 4.16.2, owner, 21 Dec 2026).
- **The built-in role `kiosk`:** `printers.view`, `printers.operate`, `notifications.view`. It is
  installed with the other built-in roles, and a new kiosk gets it. Until the backlog item on built-in
  roles lands (section 13), it follows today's rules for built-in roles.
- **`kiosks.manage`** allows the Kiosks tab: making, editing and deleting kiosks, setting their roles
  and settings, the kiosk farm values, connecting screens (both ways) and disconnecting them. It is
  granted to `admin`, and a farm owner can add it to any role. The permissions doc warns that whoever
  holds it can connect a screen with any permission a kiosk may hold, including `printers.operate`.
  It is not restricted the way `users.manage` is, because a kiosk can never hold more than the three
  permissions above.
- Clears and checks from a kiosk are recorded as the kiosk and the screen ("Farm screen · By the
  rack"), and they count as a visit (spec 2.1.8).
- "Who are you?" before an action is an idea at the end of the backlog ({12.4s}).

## 2. Two kinds: touch screen and display board

The kind is a kiosk's own setting ("Kind" in the kiosk dialog). It has no farm value.

| | Touch screen | Display board |
|---|---|---|
| Navigation | bottom bar: Overview, Printers, Notifications | none, one screen |
| Buttons | Cleared, Checked, mode, fold places | none |
| Screen saver | after N minutes without a touch | never |
| Keep the screen on | setting | always |
| Back to the overview | after N minutes without a touch | not needed |
| Default display style | the kiosk farm value | Small cards **[default]** |

A new display board starts with its own display style set to Small cards, so a whole farm fits on one
TV with nothing to scroll.

## 3. Signing in a screen

The sign-in page gets a second button below "Sign in", after an "or" divider: **"Kiosk mode"**, with
the hint "For a shared screen at the farm" and the Carbon `Screen` icon. It opens the connect screen.
The connect screen always draws at 150 % **[default]**, since it runs before the kiosk's size is known.

**The connect screen** has the logo and a quiet "Sign in with a password" link at the top, the title
"Connect this screen", and two columns with an "or" rule between them:

- **QR code.** The QR code is about 312 px wide at 150 %. Beside its caption "Scan with the phone of an
  administrator" is a countdown ring like an authenticator app's: a brass arc that shrinks as the code
  ages. There are no numbers on it. Its accessible name is "The code changes in 7 minutes". At the end
  the kiosk fetches a new code without a reload.
- **Code.** "Or type the code from the farm settings", eight boxes in two groups of four, and a keypad:
  1 to 9, then 0 and Delete. Keys are 76 × 48 at 150 % (114 × 72 px). When the eighth digit goes in,
  the code is sent. A wrong or expired code clears the boxes, marks them red and reads "Wrong code. Ask
  for a new one in Settings → Kiosks."

**QR flow** (a device grant, as in RFC 8628):

1. The kiosk asks for a pairing: `POST /api/kiosk/pairings` (public). The answer has a public `code`
   (10 characters **[default]**), a `secret` that only this kiosk keeps, and `expiresAt` (now + 10 min).
2. The QR code holds `<origin>/pair?code=<code>`.
3. The administrator's phone opens `/pair`, signs in if needed and shows "Connect a screen": a
   radio list of kiosks (name, kind, roles), a "Screen name" field and "Connect". Without
   `kiosks.manage` the page says "Only people allowed to manage kiosks can connect a screen."
4. "Connect" sends `POST /api/kiosk/pairings/{code}/approve` with the kiosk id and screen name.
5. The kiosk asks every 2 seconds, `POST /api/kiosk/pairings/claim` with its `secret`. Once the
   pairing is approved, the answer sets the session cookie and returns `Me`. A photo of the QR code
   gives nobody a session: the session goes only to the device that holds the secret.
6. The phone shows "Screen connected: “By the rack” now works as “Farm screen”. You can disconnect it
   in Settings → Kiosks." and a link to the Kiosks tab.

**Code flow:**

1. On the Kiosks tab, "Connect a screen" on a kiosk opens a dialog: "A new screen for “Farm screen”",
   the code in 44 px mono ("4831 2706") with the ring, "Type this code on the kiosk. It works once, for
   10 minutes.", "New code" and "Done".
2. The kiosk sends `POST /api/kiosk/redeem` with the code. A good code sets the session cookie. The
   screen is named "Screen 1", "Screen 2", … (the first free number for that kiosk) and can be renamed
   in the list.
3. **Rate limit:** five wrong codes per minute from one address, then `429` for the rest of the minute.
   **[default]** A code is single use and is gone once redeemed or expired.

## 4. Kiosk sessions

- A kiosk session is a row in `sessions` with the screen's name, who connected it and when, and when it
  was last seen.
- **The session renews itself:** every authenticated request moves its expiry to now + the kiosk's
  session length. Normal sessions keep their fixed 14 days.
- **Session length:** the setting "Stay signed in", in days without contact, 1 to 365 **[default]**,
  14 by default.
- "Last seen" is written at most once a minute per session. **[default]**
- **Disconnect** (on the Kiosks tab) deletes the session. The server sends `session.revoked` to that
  session's event stream, and the screen shows the connect screen within seconds. Turning a kiosk into
  a normal user is not possible **[default]**. Deleting a kiosk deletes all its screens.
- **When the session expires,** the kiosk shows the connect screen with no error message. **A server
  that does not answer is not an expired session:** the kiosk keeps its last view with the existing
  connection banner.

## 5. The touch screen frame

- **Top strip,** 40 px at 100 % (60 px at 150 %): the logo lockup, then on the right the live dot and
  "live", and the clock in mono. The clearing hold banner and the connection banner sit under it, as in
  the app.
- **Bottom bar,** 60 px at 100 %: three equal tabs, each with a 22 px icon and a label at label size.
  The current tab has the brass tint. Notifications shows its unread count as a brass pill.
- **Addresses:** a kiosk uses the app's own addresses: `/` (Overview), `/printers` (new),
  `/printers/{id}`, `/notifications`. `/printers` is for kiosks only; anyone else is sent to `/`.
  **[default]** Any other page shows **"Not on this screen"**: a lock icon, "This page is for
  administrators. Open it on your own phone or computer." and the button "Go to the overview". The
  server refuses those requests anyway (403).
- The kiosk has no sidebar, account page, sign-out, tag filter, farm menu or "I'm going".
- **Back to the overview:** after "Back to the overview" minutes without a touch (2 by default, 0 =
  never), a kiosk that is not on the overview goes there, and any open dialog closes.

## 6. Overview

Two columns, as in `k-overview.png`:

- **Left, 236 px:** "Next visit" with the big line ("Go now" or the time) and "The round after 15:10"
  in muted text. Under it, **"On the farm now":** counts with state icons, 36 px rows: Printing,
  Heating, Need you, Idle, Offline, Out of service. A zero is shown in the faint colour.
- **Right:** "Needs you" with its count, then the groups of spec 4.1.9 in the person's order. Each row is at
  least 64 px tall: the name (18 px semibold) and the place, the detail (allowed to wrap to two lines),
  the waiting time, and a 168 px wide button. Check rows have **"Checked"** (kiosk only; the app keeps
  "Mark as checked"), plate rows have "Cleared", and other groups have a quiet "Open" with a chevron
  that opens the printer. "Mark all as checked" stays as in spec 4.1.9.
- **Nothing needs you:** the right column shows a green check, "Nothing needs you" and "The next print
  ends at 15:10."

## 7. Printers

- Places in the kiosk's display style (spec 4.1.10), with the five styles and the "Places" rule. The kiosk has
  no style button; the style comes from the kiosk settings.
- Place headings fold, 44 px tap area, as in spec 4.1.10.
- **A card narrower than 13rem drops its photo** so the state has room (at 150 % a four-wide rack gives
  12.2rem cells). The rule applies on kiosks only. **[default]**

## 8. A printer

- **Head:** "Back" (a 48 px button with an arrow; it goes to the tab the person came from), the name
  (24 px semibold) with the place under it, and on the right the mode switch (Auto, Manual, Out of
  service) at 44 px.
- **Left, 440 px:** the camera with its "Full screen" button (spec 4.9.1), then the heaters.
- **Right:** the action panel when there is one ("Plate to clear" with a full-width 56 px "Cleared",
  or the check panel), then "Print" (file, end), then "Recent events" (three lines).
- No "System" tab and no "Printer settings" link.
- **Room for printer control later:** when that comes (backlog), the page gets tabs under the head,
  "Status" and "Control", like the printer page in the app. This design draws no tabs.

## 9. Notifications

The notifications page as it is, at the kiosk's size, with the kiosk's own read state. "Delete all"
never shows, since a kiosk cannot hold `notifications.manage`.

## 10. Display board

One screen, 1920 × 1080 at 150 % in the mockup, in three columns: "Next visit" and "On the farm now"
(220 px), "Needs you" without buttons (400 px), and "Places" in the board's display style (Small cards
by default), with fold controls hidden and every place open. No bottom bar. Nothing on it responds to a
touch.

## 11. Size, screen saver, keeping the screen on, animations

- **Size:** 100 %, 125 % or 150 %, set on the root font size, so every rem token scales. 100 % by
  default. **[default]** At 150 % a 44 px target is 66 px, which a dense 1280 × 800 panel of a few inches needs
  for a finger.
- **Screen saver** (touch screens only): after "Screen saver" minutes without a touch (5 by default,
  0 = never), an overlay covers the page: `rgb(13 12 11 / 0.84)` with a 6 px blur. In the middle is the
  barrel mark at about 225 px (150 at 100 %) with its top layer animating, then the clock (44 px mono),
  then "8 printers need you" with the warning icon when any do, then "Touch the screen to wake it" in
  muted text. **The first touch only removes the overlay**; it does not reach the page. A new
  "Needs you" item updates the count but does not remove the overlay. **[default]**
- **Keep the screen on:** a setting, on by default, that holds a Screen Wake Lock while the page is
  visible and takes it again when the page becomes visible. The setting says "Works only when the farm
  is opened over HTTPS." On a display board it is always on.
- **The logo animation** (`docs/design/kiosk/logo-animation.html`): the top layer grows from a dot to a full layer while a
  small brass nozzle rides its end, holds, then fades, in a 4-second loop. The still frame is the logo
  as drawn.
  - On the sign-in page and in the screen saver, it loops.
  - In the sidebar (and the kiosk's top strip), it plays only while at least one printer is printing.
  - **The setting "Animations: on / off"** has a farm value and a personal override (spec 9.4a), on
    the Personalisation tab, and a kiosk has it too. Off, or a system "reduce motion" preference, shows
    the still logo and stops every other animation the app owns, except loading spinners: they show
    that work is going on, so they keep turning.

## 12. Settings

**Kiosk settings, with a farm value and a per-kiosk value.** The farm values are the "Every kiosk"
block on the Kiosks tab. A kiosk's own values are in its dialog, and each empty field shows the farm's
value ("Farm: 14 days without contact").

| Setting | Values | Default |
|---|---|---|
| `kioskSessionDays`, "Stay signed in" | 1 to 365 days without contact | 14 |
| `kioskSize`, "Size" | 100, 125, 150 % | 100 **[default]** |
| `kioskDisplayStyle`, "Show printers as" | the five display styles of spec 4.1.10 | Cards |
| `kioskDisplayPlaces`, "Places" | all open, first open, all closed | all open |
| `kioskBackToOverviewMin`, "Back to the overview" | 0 to 60 minutes, 0 = never | 2 |
| `kioskScreenSaverMin`, "Screen saver" | 0 to 120 minutes, 0 = never | 5 |
| `kioskKeepAwake`, "Keep the screen on" | on, off | on |
| `kioskCameraLight`, "Light the camera while it is on the screen" | on, off | on |
| `kioskWalkTimers`, "Timers during a walk-through" | both apply, a slideshow stays, a slideshow stays and no saver | a slideshow stays |

**Per kiosk only:** name, kind (touch screen, display board), roles, what it shows (section 13a), and
for a display board "Screen": the overview (section 10) or the walk-through, which runs as a slideshow
without buttons (walk-through spec, section 8).

**The walk-through on a touch screen.** The Printers tab gets a "Walk-through" button that opens the
walk-through over the printers the kiosk shows, with buttons sized for a finger at the kiosk's size. The
bottom bar keeps its three tabs. How "Back to the overview" and the screen saver treat a walk-through is
`kioskWalkTimers` (walk-through spec, section 8).

**Person settings that a kiosk also has,** set by the administrator in the kiosk dialog: language, time
zone and the new `animations` (farm + person, on by default). The visit settings follow the farm's.

The level icons next to each kiosk setting show two levels, "Farm · Kiosk".

## 13. The Kiosks tab

Farm settings gets a third tab, **"Kiosks"** (`/settings?tab=kiosks`), for people with
`kiosks.manage`. Two columns, as in `a-kiosks.png`:

- **Left, "Kiosks"** with "Add a kiosk". Each kiosk is a surface card:
  - the head: the kind icon, the name, "Touch screen · operator" (kind and roles), "Edit", and
    "Connect a screen";
  - one row per screen: a connection icon (green while seen within 2 minutes **[default]**), the screen
    name, "connected by admin, 27 Oct", "online now" or "seen 3 days ago", and "Disconnect" (asks
    first **[default]**).
- **Right, "Every kiosk":** "The farm’s values. A kiosk can set its own." and the settings from section
  12 with the "Farm · Kiosk" level icons, then "Save".
- **The kiosk dialog** ("Kiosk “Farm screen”"): Name, Kind (two radio cards with hints), Roles
  (checkboxes with the permission hints; roles with `is_admin` are not listed), a note "On a kiosk only
  these permissions work: see printers, work with printers, read notifications. A display board can only
  see.", "Shows" (section 13a), and "Own settings" with the kiosk settings, language, time zone and animations. "Add a kiosk" opens the
  same dialog empty, with the `kiosk` role ticked.

### 13a. What a kiosk shows

- A kiosk's own setting "Shows": "All places" (the default) or a chosen set of places and single
  printers. **[default: part of this design]**
- It narrows every printer the kiosk shows: the overview counts, "Needs you", the places, the board,
  and the next visit's names. Notifications are not narrowed. **[default]**
- The server applies it. A kiosk asking for a printer it does not show gets 404 **[default]**, so a
  board in the office cannot be used to look at the rest of the farm.

## 14. Defaults chosen by the designer

Every **[default]** above, in one list. The owner confirmed 2, 6, 12, 13 and 15 on 2026-10-29; the
others stand as chosen.

1. Kiosks are not listed on the Access page; one line points to Farm settings → Kiosks.
2. A display board holds `printers.view` only, whatever its roles.
3. A new display board starts with its own display style set to Small cards.
4. The connect screen draws at 150 %, before the kiosk's size is known.
5. The QR pairing code is 10 characters; the typed code is 8 digits.
6. Five wrong codes per minute from one address, then `429` until the minute ends.
7. Code sign-in names the screen "Screen N"; it is renamed in the list.
8. Session length can be 1 to 365 days; "last seen" is written at most once a minute.
9. A kiosk cannot be turned back into a normal user; deleting it removes its screens.
10. `/printers` is for kiosks only; other people are sent to `/`.
11. Cards narrower than 13rem drop their photo, on kiosks only.
12. Size is 100 % by default.
13. A new "Needs you" item does not remove the screen saver; the count on it changes.
14. A screen is "online now" while seen within 2 minutes; "Disconnect" asks first.
15. "What a kiosk shows" is part of this design, narrows everything but notifications, and the server answers
    404 for a printer the kiosk does not show.
16. The kiosk button is "Checked"; the app keeps "Mark as checked".

## 15. Strings

The Ukrainian catalog uses the formal «ви». Existing strings (state labels, group names, "Cleared",
"Next visit", "Go now", "The round after", "Nothing needs you" family, "Back", "Full screen") are not
repeated here.

| Use | EN | UK |
|---|---|---|
| Sign-in button | Kiosk mode | Режим кіоска |
| Sign-in hint | For a shared screen at the farm | Для спільного екрана на фермі |
| Divider | or | або |
| Connect title | Connect this screen | Підключити цей екран |
| QR caption | Scan with the phone of an administrator | Відскануйте телефоном адміністратора |
| Ring, accessible name | The code changes in {n} minutes | Код зміниться за {n} хвилин |
| Code heading | Or type the code from the farm settings | Або наберіть код із налаштувань ферми |
| Wrong code | Wrong code. Ask for a new one in Settings → Kiosks. | Код не підійшов. Новий можна взяти в Налаштуваннях → Кіоски. |
| Keypad delete | Delete | Стерти |
| Password link | Sign in with a password | Увійти з паролем |
| Tab | Overview | Огляд |
| Tab | Printers | Принтери |
| Counts heading | On the farm now | На фермі зараз |
| Counts | Printing / Heating / Need you / Idle / Offline / Out of service | Друкують / Гріються / Потребують вас / Простоюють / Не на зв’язку / Не працюють |
| Kiosk check button | Checked | Перевірено |
| Row button | Open | Відкрити |
| Screen saver | {n} printers need you | {n} принтерів потребують вас |
| Screen saver | Touch the screen to wake it | Торкніться екрана, щоб розбудити |
| Blocked title | Not on this screen | На цьому екрані цього немає |
| Blocked text | This page is for administrators. Open it on your own phone or computer. | Ця сторінка для адміністраторів. Відкрийте її на своєму телефоні чи комп’ютері. |
| Blocked button | Go to the overview | На огляд |
| Settings tab | Kiosks | Кіоски |
| Add | Add a kiosk | Додати кіоск |
| Kind | Touch screen | Сенсорний екран |
| Kind hint | Big buttons: clear plates, mark checks, change modes | Великі кнопки: зняти друк, перевірити, змінити режим |
| Kind | Display board | Табло |
| Kind hint | Overview and places on one screen, nothing to press | Огляд і місця на одному екрані, без кнопок |
| Kiosk action | Connect a screen | Підключити екран |
| Screen action | Disconnect | Відключити |
| Screen line | connected by {name}, {date} | підключив {name}, {date} |
| Screen line | online now / seen {ago} | на зв’язку зараз / був {ago} |
| Farm block | Every kiosk | Усі кіоски |
| Farm block hint | The farm’s values. A kiosk can set its own. | Значення ферми. Кожен кіоск може мати власні. |
| Setting | Stay signed in | Не виходити |
| Value | {n} days without contact | {n} днів без зв’язку |
| Setting | Size | Розмір |
| Setting | Back to the overview | Повертатися на огляд |
| Setting | Screen saver | Заставка |
| Value | after {n} min without a touch / never | через {n} хв без дотиків / ніколи |
| Setting | Keep the screen on | Не вимикати екран |
| Setting note | Works only when the farm is opened over HTTPS. | Працює, лише коли ферму відкрито через HTTPS. |
| Setting | Animations | Анімації |
| Setting | Shows | Показує |
| Shows option | All places | Усі місця |
| Levels tooltip | Farm · Kiosk | Ферма · Кіоск |
| Dialog title | Kiosk “{name}” | Кіоск «{name}» |
| Cap note | On a kiosk only these permissions work: see printers, work with printers, read notifications. A display board can only see. | На кіоску діють лише ці дозволи: бачити принтери, працювати з принтерами, читати сповіщення. Табло може лише дивитися. |
| Own settings | Own settings | Власні налаштування |
| Inherited | Farm: {value} | Ферма: {value} |
| Code dialog title | A new screen for “{name}” | Новий екран для кіоска «{name}» |
| Code dialog text | Type this code on the kiosk. It works once, for 10 minutes. | Наберіть цей код на кіоску. Він спрацює один раз і діє 10 хвилин. |
| Code dialog | New code | Новий код |
| Phone title | Connect a screen | Підключити екран |
| Phone text | A screen asks to sign in. Choose the kiosk it works as. | Екран просить входу. Виберіть, яким кіоском він працюватиме. |
| Phone field | Screen name | Назва екрана |
| Phone button | Connect | Підключити |
| Phone, no permission | Only people allowed to manage kiosks can connect a screen. | Підключати екрани можуть лише ті, кому дозволено керувати кіосками. |
| Phone done | Screen connected | Екран підключено |
| Phone done text | “{screen}” now works as “{kiosk}”. You can disconnect it in Settings → Kiosks. | «{screen}» тепер працює як «{kiosk}». Відключити його можна в Налаштуваннях → Кіоски. |
| Access line | Kiosks: {n}. They are managed in Farm settings → Kiosks. | Кіоски: {n}. Ними керують у Налаштуваннях ферми → Кіоски. |
| Permission hint | `kiosks.manage`: kiosks and their screens | `kiosks.manage`: кіоски та їхні екрани |
| Screen default name | Screen {n} | Екран {n} |

## 16. Out of scope and backlog

- Built-in roles that can be edited and deleted ({12.4p}): built-in roles are the ones a fresh install
  creates, and updates add new permissions to them. Deleting one asks first. Today they cannot be
  deleted, and this design does not change that.
- Printer control on the printer page ({12.4q}): load and unload filament, cold pull, motors,
  temperatures. This design only leaves room for a "Control" tab.
- Pause, resume, cancel and emergency stop: the app sends printers no commands yet. They need a design
  of their own.
- Turning the backlight off and on, and waking the screen from the device ({12.4r}): for a possible
  native kiosk app.
- "Who are you?" before an action ({12.4s}): an idea, at the end of the backlog.
- A camera tab with every camera live: rejected, too heavy for a small computer.
- A separate kiosk address (`/kiosk`): dropped in favour of the button on the sign-in page.
