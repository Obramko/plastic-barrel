# Google Chat and sign-in with Google

Status: designed with the owner on 2026-11-16 (backlog F177 and F178; main design {4.8.2}, {6.3}, {12.1},
{12.4}). Not built.

The farm talks to people through one chat channel today, the Telegram bot (`packages/ext-telegram`), and
people sign in with a username and a password. This design adds a second channel, Google Chat, and sign-in
with a Google account. The two share one Google Cloud project, one settings page and one setup guide, so a
farm owner visits the Google Cloud console once.

The design builds on the main design (`2026-10-25-farm-manager-design.md`), the notifications design
(`2026-11-13-notifications-design.md`, "the notifications design") and the quiet hours that F166 added.
Decisions the owner made are marked **[owner]**. Values the owner did not rule on are marked **[default]**
and listed in section 13.

The running example: the farm runs on the Google Workspace domain `catfarm.example`. Tabby owns the farm and
is its admin. Whiskers and Ginger work shifts. Pumpkin is new and has no account yet. The printers are Luna,
Mittens and Tiger. The team talks in a Google Chat space called "Cat farm".

## 1. What Google allows

These facts decide the shape of the design. Each was checked in Google's documentation on 2026-11-16.

{1.1} Google Chat for a farm that runs its own server needs a Google Workspace Business or Enterprise
account. Incoming webhooks need one (developers.google.com/workspace/chat/quickstart/webhooks), and so does
building a Chat app or calling the Chat API (developers.google.com/workspace/chat/troubleshoot-chat-apps). A
Chat app reaches people outside its Workspace organisation only through a public Google Workspace
Marketplace listing, which Google reviews (developers.google.com/workspace/chat/apps-publish). Each farm runs
its own app, so in practice a farm's bot serves the people of the farm's own organisation.

{1.2} An incoming webhook only posts into one space. It cannot receive anything, so a button in its message
can open a link but cannot act on the farm.

{1.3} A Chat app with an HTTP endpoint receives events from Google as HTTPS requests with a bearer token.
With the console's "Authentication Audience" set to the endpoint URL, the token is a Google-signed ID token
whose audience is that URL and whose email is `chat@system.gserviceaccount.com`
(developers.google.com/workspace/chat/verify-requests-from-chat). The app answers within 30 seconds; a
later answer goes out as a new message through the API.

{1.4} The events are `MESSAGE` (a slash command arrives inside it as `message.slashCommand.commandId`),
`ADDED_TO_SPACE`, `REMOVED_FROM_SPACE`, `CARD_CLICKED` (a button's parameters arrive in
`common.parameters`) and `APP_COMMAND`. A synchronous answer to a click on the app's own message may
replace that message (`actionResponse.type = UPDATE_MESSAGE`) or open a dialog.

{1.5} To post on its own the app uses a service account with the scope `chat.bot`, which the app grants
itself without a Workspace admin. Outside Google Cloud the documented way to hold that account is a JSON
key. With it the app creates messages (`spaces.messages.create`, with its own `client-…` id and a thread
key), edits only its own messages (`spaces.messages.patch`) and deletes them. Limits: one new message per
second in a space, 3,000 writes a minute per project, 32 KB per message
(developers.google.com/workspace/chat/limits).

{1.6} A message can be sent without a sound (`NOTIFICATION_TYPE_SILENT`), but not in a direct message and
not as a reply in a thread. A message in a space can be shown to one person only (`privateMessageViewer`).

{1.7} The app can find an existing direct message with a person (`spaces.findDirectMessage`) but cannot
open one: the person adds the app or writes to it first.

{1.8} A person in a Chat event is `users/{id}`. Google does not document that this id equals the `sub` of
the same person's sign-in, nor that events always carry the person's email. The design therefore links
people explicitly and never matches on email or id.

{1.9} Card text supports `<b>`, `<i>`, `<s>`, `<font color>`, `<a href>` and `<br>`. A mention is written
`<users/{id}>` in a message's text. The documentation does not say whether a mention inside a card, or one
added by an edit, notifies the person, so the design rings people only with new messages whose text holds
the mention.

{1.10} Sign-in with Google is OpenID Connect and works for any Google account. An app that asks only for
`openid`, `email` and `profile` needs no verification by Google and no list of test users
(support.google.com/cloud/answer/15549945). The redirect address must match a registered one exactly and
use HTTPS. The token's `sub` is the stable key of the account; `email_verified` says the address was
checked; `hd` names the Workspace domain and is missing for a personal account.

{1.11} Space members choose how a space notifies them: All, Main conversations (new top-level messages,
mentions and replies in threads they follow), For you (mentions and followed threads) or None
(support.google.com/chat/answer/7655718). A reply in a thread nobody follows rings only the people it
mentions.

## 2. Scope

{2.1} The farm and its people are on Google Workspace **[owner]**. The bot is a full Chat app with buttons;
a webhook alone is rejected because it cannot take a press.

{2.2} In scope, in four phases **[owner]**:

1. Sign-in with Google, the farm's public address and the **Google** settings page (sections 3 to 5).
2. What every channel gains: a switch per linked chat, linking by a button from the bot, knowing who pressed
   a button in a group, short-lived credentials and the bot's status (section 6).
3. The Google Chat bot in direct messages, doing what the Telegram bot does in a private chat (section 7).
4. The day thread in spaces (section 8).

{2.3} Out of scope, recorded in the backlog **[owner]**: reading presence, at least holidays, from Google
Calendar (F179); a day thread in Telegram groups (F180, since built: {8.8}); other sign-in providers (F181; the code keeps a
provider name so one can be added); turning password sign-in off (F182). Also out: Google Chat for people
outside the farm's Workspace organisation, a Marketplace listing, and any change to kiosks.

## 3. One Google Cloud project

{3.1} The owner creates one project from the farm's Workspace account and, in this order:

1. sets up the Google Auth Platform: user type External or Internal, publishing status In production, the
   scopes `openid`, `email` and `profile` only;
2. creates an OAuth client of type "Web application" with the farm's redirect address (section 4.2);
3. enables the Google Chat API;
4. configures the Chat app: name, avatar, description, interactive features on, "Join spaces and group
   conversations" on, connection "HTTP endpoint URL" with the farm's event address, Authentication Audience
   "HTTP endpoint URL", visibility for the organisation or chosen people and groups, and the slash commands
   of section 7.6;
5. creates a service account and a JSON key for it.

{3.2} The guide (section 12) walks through these pages. The farm's **Google** settings page shows both
addresses with a copy button and takes the client ID, the client secret and the key file.

{3.3} If the farm's host is behind Cloudflare Access or another sign-in gate, the event address must bypass
it, because Google cannot sign in there. The guide says so.

## 4. The farm's public address and the Google settings page

{4.1} The server does not know the address people open it at; only the Telegram extension reads
`PB_WEB_URL`. A new farm setting, **Public address** (`publicUrl`, scope farm, empty by default), holds it,
for example `https://farm.catfarm.example`. It sits under Farm settings → Farm. Sign-in with Google and
Google Chat stay off while it is empty, and the Google page says why. `PB_WEB_URL` still wins for the
Telegram extension where it is set.

{4.2} The addresses derive from it: the redirect address `{publicUrl}/api/auth/google/callback` and the
event address `{publicUrl}/ext/google-chat/events`.

{4.3} Farm settings → External services gets a fourth section, **Google**, beside Spoolman, GitHub and
Telegram **[owner]**. Top to bottom:

- **Addresses for Google Cloud**: the two addresses, each with **Copy**.
- **Sign in with Google**: the client ID (plain text), the client secret (write-only: the page shows when it
  was saved and offers **Replace** and **Remove**), the checkbox **Allow new users to sign in** with the
  list of Workspace domains (section 5.5), and a state line.
- **Google Chat**: the service account key (a JSON file; the page shows the account's email and when it was
  saved, with **Replace file** and **Remove**), the bot's state ("The bot is reachable. Last request from
  Google at 13:18"), and the linked spaces, each with **Configure** (section 8.7).

{4.4} The client secret and the key are farm secrets (`farm_secrets`, AES-256-GCM under `PB_SECRET_KEY`),
like the GitHub token and the Spoolman password. The API reports only whether each is set and when. The
server checks that the key file is a service account key and keeps it whole. Neither value appears in a log,
an error or a backup without the secret key.

{4.5} The page needs `settings.manage`, like the other external services.

## 5. Sign in with Google

{5.1} The sign-in page keeps the password form as its first part. Below it, after "or", comes **Sign in with
Google**, then **Kiosk mode** as today **[owner]**. The Google button follows Google's branding rules for a
dark page. It shows only when sign-in with Google is set up (client ID, secret and public address).

{5.2} The flow is OpenID Connect's authorisation code flow with PKCE, `state` and `nonce`, through the
`openid-client` library and Google's discovery document. `GET /api/auth/google/start` sends the browser to
Google and keeps the three values in a short-lived, signed, HTTP-only cookie. `GET
/api/auth/google/callback` checks them, exchanges the code, checks the ID token and then:

- if a farm user has this Google account linked (by `sub`), signs that user in with a session exactly like a
  password sign-in (same cookie, same 14 days);
- otherwise, if new users are allowed and the account qualifies (section 5.5), creates the user and signs
  them in;
- otherwise returns to the sign-in page with "The account whiskers@example.com is not linked to any
  farm account. Sign in with your password and link Google on your account page."

{5.3} The farm keeps no Google tokens. It reads the ID token once and stores the link.

{5.4} **Linking.** The account page gets a **Google** row on its General tab: "Not linked" with **Link
Google**, or the linked address with **Unlink**. Linking runs the same flow with the purpose "link" and
attaches the account to the signed-in user. A Google account links to one farm user at most; a second
attempt says which user has it, if the person may see users, or only that it is taken. Unlinking needs no
password. Admins see each user's linked address on the Access tab.

{5.5} **New users [owner].** Farm settings → External services → Google has a checkbox, **Allow new users
to sign in**, off by default **[default]**, and a list of Workspace domains. With the box on, a Google
account that is linked to nobody, whose `email_verified` is true and whose `hd` is one of the domains, gets
a new farm user on its first sign-in. The user has no roles, so they see only their account page. The
username is the part of the email before `@`, made unique with `-2`, `-3` and so on. Admins see "Waiting for
a role" beside such users on the Access tab and a count on the tab; nothing goes to chats, since the bot
serves running the farm.

{5.6} The new user's first page says: "Your account is created. The farm's admin has not given you a role
yet, so there is nothing to see here. The admins have been told." with **Sign out**.

{5.7} Passwords stay. A user created by Google sign-in has no password until they set one on the Password
tab. Kiosks keep their pairing and never use Google.

{5.8} Sign-in attempts through Google count against the same per-address limit as password attempts. A
callback without a matching cookie, with a wrong state or with an expired code fails with one message, "Sign
in with Google did not finish. Try again."

## 6. What every channel gains

These are changes to the core's channel API. Each is named by what it does, so the Telegram extension and
any later channel can use it.

{6.1} **A switch per linked chat [owner].** Every linked chat, private or group, gets **Send notifications
here**, on by default. Turned off, the chat stays linked: commands, buttons and answers work, but no new
notification, visit announcement or reminder goes there. The account page shows the switch beside each of
the person's chats in every channel, Telegram included. For a group chat the person who linked it or an
admin may change it. The link list (`GET /api/channel-links`) carries the flag, and the channels skip
sending to a chat that has it off.

{6.2} **Linking by a button from the bot [owner].** Next to the code, the core accepts a link offer: the
channel extension asks for one for a chat it does not know (`POST /api/channel-links/offers` with the
channel, the chat address, the kind of chat, the chat's name and the person's id in the channel), gets a
token valid for 15 minutes **[default]**, and shows a button that opens `{publicUrl}/connect/{token}`. That
page needs a signed-in person (any way of signing in, including Google), names the chat ("Google Chat:
direct message" or "Google Chat space Cat farm") and asks **Connect** or **Cancel**. Accepting links the chat
to that person exactly as a redeemed code would, and the extension tells the chat. The code (`/link CODE`)
keeps working in every channel **[owner]**.

{6.3} **Who pressed.** A link of a private chat records the person's own id in the channel (`actor`): the
Telegram user id, or `users/{id}` in Google Chat. When someone presses a button in a group chat, the
extension passes the presser's id, and the core finds the person through their private link. This replaces
Telegram's shortcut, where a private chat's id equals the user's id. A press by someone with no private link
is refused with `link_not_found`, and the extension tells only that person how to connect.

{6.4} **Short-lived credentials.** A channel whose service needs a long-lived secret gets, from the core, a
token that expires instead of the secret. `POST /api/channel-credentials/{channel}` with the new permission
`channels.credentials` returns `{ accessToken, expiresAt }`. For Google Chat the core signs a JWT with the
service account key and exchanges it at Google for an access token with the scope `chat.bot`, valid one
hour. The key never leaves the core. A kiosk may not hold the permission.

{6.5} **The bot's state.** The bot report (`PUT /api/channel-links/{channel}/bot`) gains the time of the
last request the channel's service made to the extension, so the settings page can say the bot is
reachable. The Google Chat extension reports at most once a minute.

{6.6} **Group chat settings.** A linked group chat carries a small set of settings that only some channels
use, stored with the link and read and written through `GET` and `PUT
/api/channel-links/{channel}/{address}/settings`. The person who linked it or an admin may change them.
Google Chat uses them for the day thread (section 8.7).

## 7. The Google Chat bot

{7.1} The bot is an extension, a separate process from the same image, like the Telegram bot (main design
{5.3.4}): `packages/ext-google-chat`, compose service `google-chat` behind the profile `google-chat`. It
holds an API token with `channels.link`, `channels.credentials`, `notifications.view` and `printers.view`.
It listens on port 8090 inside the compose network.

What both bots do the same way (grouping, the texts, which buttons a notification gets, the record) moves
out of `ext-telegram` into a shared package, so the two channels cannot drift apart. Each extension keeps
only what its service needs: how a message is sent, edited and pressed.

{7.2} nginx sends `/ext/google-chat/` to `google-chat:8090`, resolving the name through Docker's DNS on each
request as it already does for the app, so nginx starts while the profile is off and answers 502 for that
path. The server itself never sees Google's events.

{7.3} Every request is checked before anything else: the bearer token must be a Google-signed ID token with
the event address as audience, `email_verified` true and email `chat@system.gserviceaccount.com`
(google-auth-library's `verifyIdToken`). Anything else gets 401 and a log line without the token.

{7.4} **Linking a direct message [owner].** When someone writes to the bot and their direct message is not
linked, the bot answers "I don't know who you are on the farm yet." with a card button **Connect to the
farm** (section 6.2). After the person confirms, the bot writes "Done. Notifications for Luna, Mittens and
Tiger will come here." `/link CODE` works too.

{7.5} **What a direct message gets.** The same as a Telegram private chat:

- notifications, collected for the person's grouping window, with the clear and spool buttons: **Cleared**,
  **Cleared + repeat**, **Rejects…** with the per-part counts in a dialog, **Spool replaced**, **Yes**,
  **No**, **Switch off**, **Back to auto**;
- start confirmation (`/confirm`) with **Confirm**, **This time only** and **Save this compatibility**;
- "Until when do you stay?" with time buttons;
- "Time to go" with **I'm going** and **Not going**, edited to say who is coming;
- the closed lines of a message marked ✓ and its buttons removed, when `closedMessages` is `mark`;
- everything sent and pressed written to the record of sent messages (notifications design §10).

Buttons are card buttons whose parameters carry the same actions as Telegram's callback data. A press
answers within 30 seconds with `UPDATE_MESSAGE` where the message changes, or with a dialog where a choice
follows (rejects, another time).

{7.6} **Commands.** The bot reads the same commands as the Telegram bot in a direct message: `/status`,
`/help`, `/link`, `/unlink`, `/confirm`, `/quiet`, `/leaving`, `/break`, `/staying`, `/coming`, `/dropby`,
`/skip` (`/free` and `/busy` went with free hours in the scheduler rethink of November 2026). The guide lists them with fixed command ids to enter in the console, which gives
people autocomplete; the bot also reads a typed command that the console does not list, as plain text.

{7.7} **Quiet hours [owner].** Google cannot send a silent direct message ({1.6}), so the bot holds what
would have gone out quietly. Danger to the hardware goes at once when the person kept "danger rings". When
the person's quiet stretch ends, the bot sends one message with what is still open, built from the open
notifications for that person at that moment, so a restart loses nothing and what someone else closed in
the night is left out. Example: Whiskers is quiet from 23:00 to 07:00. Luna finishes at 02:10, Mittens runs
out of filament at 03:40, Tiger's hotend fails at 04:00. Whiskers gets the Tiger message at 04:00 and, at
07:00, one message: "Luna: clear the plate. Mittens: replace the spool."

{7.8} **Time to go.** A message cannot ring by being edited, so "Time to go" is always a new message, as the
notifications design §5.1 already says for such channels.

{7.9} Sends wait in a queue per space that keeps Google's one-message-a-second limit. A send that fails with
a 429 or 5xx is retried with backoff. Message ids are the bot's own (`client-…`), so a retry cannot post
twice.

## 8. Spaces and the day thread

The owner's team already keeps a thread a day in a Google Chat group, where the day's hours go. The bot
takes over that habit **[owner]**.

{8.1} **Linking a space.** When someone adds the bot to a space, the bot posts "Connect this space to the
farm" with **Connect** (section 6.2). The person who confirms becomes the space's linker; the space gets
what that person may see, as a Telegram group does today. `/link CODE` works in a space too.

{8.2} **The day thread.** Each day at the opening time (07:00 **[default]**) the bot starts a new thread in
the space with a head message that it keeps up to date by editing. Edits are silent. The head message holds,
top to bottom **[owner]**:

1. **When to go**, the largest line: "Next visit at 14:00" with what to do ("Luna, Mittens: clear the plate.
   Tiger: load a spool"), who is going ("Whiskers is going") and **I'm going** / **Not going**. When no visit
   is needed: "No need to go to the farm now."
2. **Visits today**: the day's visit times, past ones struck through, the next one highlighted:
   ~~08:30~~ ~~11:10~~ **14:00** 17:40 21:15.
3. **Who will be there**: one line per person with a mention, such as "@Whiskers 10:00-15:00, break
   12:30-13:00", "@Ginger 16:00-19:00", "@Pumpkin not coming today", followed by the presence buttons.
4. **Farm now**: "12 printing, 2 waiting to be cleared, 1 problem: Tiger, hotend heater".

The mockup the owner accepted as the base is in section 14; details are tuned once it runs **[owner]**.

{8.3} **Presence buttons [owner].** Under "Who will be there": **Staying until…**, **Coming…**, **Break…**,
**Leaving now**, **Not coming today** and **More…**, which holds **Dropping by…** (**Have time until…** and
**Busy** went with free hours in the scheduler rethink of November 2026). Each acts for the person who pressed it ({6.3}). A button that needs a time opens a dialog with a
few times and a field for another; after the choice the head message changes. Someone without a linked
direct message gets, visible only to them ({1.6}), "Connect your Google Chat to the farm" with **Connect**.

{8.4} **Replies in the thread.** With the default settings the bot replies in the thread with **[owner]**:

- "Time to go: visit at 14:00, @Whiskers" with **I'm going** / **Not going**, mentioning whoever the
  reminder is for, so it rings them ({1.11});
- danger to the hardware: "Tiger: hotend heater not heating, print stopped. @Whiskers @Ginger", mentioning
  the people on shift;
- a quiet trace of presence: "Whiskers is going to the 14:00 visit", "Ginger stays until 20:00", with no
  mention.

Ordinary printer notifications with their buttons go to direct messages only, unless the space's settings
add them.

{8.5} People talk in the thread as before. The bot reads nothing in the space except its commands and
presses.

{8.6} The space keeps the main design's rules for group chats: the farm's language and time zone, no quiet
hours, the farm's grouping window.

{8.7} **Space settings [owner].** **Configure** on the Google page (or the bot's `/settings` card link)
opens the space's settings. They are stored with the link ({6.6}):

| Setting | Values | Default |
|---|---|---|
| Day thread | on, off (off: the space gets notifications like a Telegram group) | on |
| Open the day thread at | a time, or with the first person on shift | 07:00 |
| Replies in the thread | any of: time to go, danger, printer notifications with buttons, presence trace | time to go, danger, presence trace |
| Mention on danger | people on shift, everyone in "Who will be there" today, nobody | people on shift |
| Head message parts | any of: when to go, visits today, who will be there, farm now | all |
| Location | the whole farm or one location (shown only with several locations) | the whole farm |

{8.8} **Telegram groups (F180, 27.11) [owner].** A Telegram group has no threads, so its day thread is
one pinned head message a day: posted and pinned without a sound at the opening time, the day before's
unpinned, edited silently as in a space. Replies (time to go, danger, the presence trace) quote it;
danger and time to go ring, the trace does not. The presence buttons sit under the head: **Leaving
now** and **Not coming today** act at once, the others ask for the time in the presser's private chat
with the bot, since Telegram has no dialogs. **More…** is left out; **Dropping by…** is a button of its
own. A bot that may not pin keeps the head unpinned. The settings are those of {8.7}, under the Telegram
page's **Linked groups**, and the day thread is on by default, existing groups included **[owner]**.

## 9. The API

New and changed endpoints, all in the public API:

| Endpoint | Permission | What it does |
|---|---|---|
| `GET /api/auth/google/start?purpose=sign-in\|link` | none / session | starts the flow ({5.2}, {5.4}) |
| `GET /api/auth/google/callback` | none | finishes it |
| `GET /api/auth/providers` | none | which ways of signing in the page offers |
| `DELETE /api/me/identities/google` | session | unlinks Google |
| `GET`, `PUT /api/settings/google` | `settings.manage` | client ID, secret, key, new users, domains; secrets write-only |
| `POST /api/channel-links/offers` | `channels.link` | a link offer for a chat ({6.2}) |
| `GET /api/channel-links/offers/{token}` | session | what the offer links |
| `POST /api/channel-links/offers/{token}/accept` | session | links it |
| `PATCH /api/channel-links/{channel}/{address}` | session (own link) or `settings.manage` | the notifications switch ({6.1}) |
| `GET`, `PUT /api/channel-links/{channel}/{address}/settings` | linker or `settings.manage` | group chat settings ({6.6}) |
| `POST /api/channel-credentials/{channel}` | `channels.credentials` | a short-lived token ({6.4}) |

Channel routes that act for a person in a group take the presser's channel id (`actor`). The link list gains
`notify`, `actor`, the chat's name and the group settings. `publicUrl` joins the farm settings.

## 10. Data

One migration per phase that needs one, each with the next free number on `origin/main`:

- `user_identities`: provider (`google`), subject (`sub`), user id, email, domain (`hd`), created at; unique
  on provider and subject. Phase 1.
- `users.awaiting_role_since`: set when sign-in creates a user, cleared when an admin gives a role. Phase 1.
- `farm_secrets` keys `google_client_secret` and `google_service_account_key`. Phase 1 and 3.
- `channel_links`: `notify` (boolean, default true), `actor` (text), `title` (text), `settings` (jsonb,
  default `{}`). Phase 2.
- `channel_link_offers`: token hash, channel, address, chat kind, title, actor, expires at. Phase 2.
- `channel_bots.last_event_at`. Phase 2.

Every new table and column gets `describeTable`.

## 11. Deployment

{11.1} `docker-compose.yml` gets a `google-chat` service like `telegram`: same image, profile
`google-chat`, command `node packages/ext-google-chat/src/main.ts`, environment `PB_API_URL`,
`PB_API_TOKEN_GOOGLE_CHAT` (passed in as `PB_API_TOKEN`) and `PB_GOOGLE_CHAT_PORT` (8090).

{11.2} The Dockerfile's production filter includes the new package. The nginx server block gains the
`/ext/google-chat/` location.

## 12. User documentation

- `docs/user/en/getting-started/google.md` and its Ukrainian twin: the Google Cloud guide of section 3 with
  screenshots of the farm's Google page, written in two parts (sign-in in phase 1, Chat in phase 3).
- `docs/user/en/daily-work/chat-bot.md`: Google Chat next to Telegram, the switch per chat, quiet hours in
  Google Chat, and (phase 4) the day thread.
- The sign-in and account pages where they describe signing in and linking.
- `docs/user/en/running-the-server/docker-compose.md`: the `google-chat` profile and the Cloudflare Access
  bypass.

## 13. Decisions

The owner decided:

1. The farm is on Google Workspace; the bot is a full Chat app ({2.1}).
2. Linking by a button from the bot and by code ({6.2}, {7.4}).
3. A person linked in two channels gets notifications in both, with a switch per chat ({6.1}).
4. Quiet hours in Google Chat hold messages until the stretch ends; danger goes at once ({7.7}).
5. Spaces live by a day thread whose head message shows when to go, today's visits and who will be there,
   with presence buttons ({8.2}, {8.3}); tuned after it runs.
6. What the thread gets is a setting per space; the default is time to go, danger and a presence trace
   ({8.4}, {8.7}).
7. Sign-in with Google for linked accounts, and for new people from listed domains when a checkbox allows it
   ({5.5}).
8. The password form stays first on the sign-in page, Google below it ({5.1}).
9. One **Google** page holds everything ({4.3}).
10. The phases and what is out of scope ({2.2}, {2.3}).

Defaults chosen without the owner:

- **Allow new users to sign in** is off until an admin turns it on.
- A link offer lasts 15 minutes.
- The day thread opens at 07:00.
- The username of a new user is the email's local part, made unique with a number.
- The bot runs as a separate extension and reaches Google through credentials the core mints; the key stays
  in the core.
- The bot's event path is `/ext/google-chat/events` on the farm's own host.
- Google Chat's commands are the Telegram commands, with the same names.
- The logic both bots share moves into one package before the Google bot is built on it.

## 14. Mockups

The owner saw these mockups (kept outside the repository):

- the day thread's head message with presence buttons;
- three ways to fill the thread with replies, of which the third became the default;
- the sign-in page with Google, an unlinked account and a new user without a role;
- the **Google** settings page.

## 15. Open points checked at build time

- Whether Chat events carry the person's email. The design does not depend on it; if they do, the connect
  page may show it.
- Whether a mention inside a card rings. The design rings only with message text ({1.9}).
- The exact JSON of an `ADDED_TO_SPACE` event for a space versus a group conversation, read from a test
  space before phase 4.
