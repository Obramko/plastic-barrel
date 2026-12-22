---
title: Set up the farm
description: The first sign-in, the farm's language and time zone, locations, places and the people who work with the farm.
---

# Set up the farm

At the end of this page the farm has its language and its clock, a place for each rack or table, and an
account for each person who works with it. You need the first admin from
[Install the manager](install.md).

## 1. Sign in

Open the manager in a browser and sign in with the first admin's username and password. The
**Language** switch under the form changes the language of the screens in this browser.

**Kiosk mode** on the same page is for a shared screen by the printers, such as a tablet on the wall. Skip
it for now. Once you [set up Google](google.md), the page also offers **Sign in with Google** under the
form.

## 2. Set the farm's language and time zone

Open **Farm settings**. The **General** tab holds the values every person gets unless they choose their
own:

- **Language**: English or Українська. Group chats in the Telegram bot use it too.
- **Time zone**: the zone times are shown in. Until you set it, the farm runs on UTC, and the manager
  reminds you on the **Locations** tab.
- **Public address**: the address people open the farm at, such as `https://farm.catfarm.example`.
  Sign-in with Google ([Set up Google](google.md)), Google Chat and the links in bot messages need it;
  leave it empty until then. When the server's `PB_WEB_URL` sets it, the field shows that address greyed
  out.

Press **Save farm settings**. Each person can choose their own language and time zone later under **Your
account**. Changing farm settings needs the `settings.manage` permission; admins have it.

## 3. Check the location

A location is a site with its own clock, places, printers and people on shift. The farm starts with one,
named "Farm", and every printer belongs to it until you add more. Open **Farm settings**, then
**Locations**.

- Press **Edit** to rename it, for example to "Cat house", or to give it its own time zone instead of the
  farm's.
- Press **Working hours** to say when this location works, for example on weekdays from 9 to 18. Under
  each day, choose **Someone is always there** or **Someone may be there** (see
  [The location's working hours](../daily-work/presence.md#the-locations-working-hours)). The manager plans visits around these hours and around the schedules people set for themselves. A
  location with neither has no visits.
- Press **Add location** only if the farm has a second site with its own printers and people.

Adding and changing locations needs `locations.manage`; managers and admins have it.

## 4. Add places

A place is a spot inside a location where printers stand: a rack, a table, the floor by the window. Places
are optional, but they let the farm page group printers the way they stand.

1. Open **Printers and places**.
2. Press **Add place**.
3. Fill in **Name**, as people call it on the farm, such as "Window sill". Pick its **Location**, its
   **Kind** (**Rack**, **Table** or **Floor**) and how many **Rows** and **Columns** of printers it holds.
4. Press **Add place**.

You put printers into places on [the next page](printers.md). Adding places needs `printers.manage`.

## 5. Add people

Each person who works with the farm gets their own account, so the manager knows who cleared a plate or
started a print.

1. Open **Access** and press **Add user**.
2. Enter a **Username** and a **Password** of at least 8 characters. Tell the person both; they can
   change the password on the **Password** tab of **Your account**.
3. Tick one or more **Roles**, then press **Add user**.

![The Add user dialog with the username, the password and the six built-in roles](../../screenshots/en/access-add-user.png)

The manager comes with six roles, from the strongest to the weakest:

| Role | Who it is for | What it may do |
|---|---|---|
| **Admin** | the owner, and anyone who runs the setup | everything, including people, roles and farm settings |
| **Manager** | the person who runs production | what an operator may do; manage orders, queues and the catalog; set print blocks and hold clearing; change anyone's schedule; add and set up printers, locations and power sources; run macros; change the own Klipper config. Not people, roles, farm settings or backups |
| **Operator** | the people who clear printers and start prints | see the farm; start prints; clear plates; confirm checks; change a printer's mode; upload and link files; put rows into queues; switch the scheduler; say that a colleague left, came or is on a break |
| **Dispatcher** | the person who hears of failures at any hour | what an operator may do; hear of stopped prints, failed starts and hardware trouble at any hour |
| **Viewer** | someone who only watches | see printers, orders and queues; change nothing |
| **Kiosk** | a shared screen by the printers, not a person | see printers; confirm checks; clear plates; use a printer's **Control** tab; pause, resume and cancel prints |

Someone who runs production and is also on call at night gets two roles, **Manager** and **Dispatcher**.

The **Roles and permissions** table on the same page shows every permission of every role, in groups:
printers, files and prints, production, people and notifications, lights, power and places, and the farm
and access. The role names and the group you are reading stay at the top while you scroll. You can change
what a role may do there, or press **Add role** to make your own. Kiosks are not people: you connect
them in **Farm settings**, on the **Kiosks** tab.

Once the farm has [sign-in with Google](google.md), people can link their Google account and sign in
with it. With **Allow new users to sign in**, someone from the farm's Workspace domain gets an account on
their first sign-in with Google. That account has no roles: it shows **Waiting for a role** on **Access**,
and the menu shows how many people wait. Press the pencil beside the name, tick the **Roles** and press
**Save**. The **Access** page also shows each person's linked Google address under their name.

To give someone another name, press the pencil beside them, change the **Username** and press **Save**.
They stay signed in, and their history, shifts and linked chats stay theirs. Next time they sign in with
the new name. Records that say who did something at that moment, such as who set a print block, keep the old
one.

When someone forgets their password, open the menu beside them, press **Password link** and then **Make a
link**. Copy the link and send it to them alone. It works once, for an hour, and you never see the password
they choose. People with a linked Telegram chat can get such a link themselves, if you let the bot make them
([Let the bot reset passwords](telegram-bot.md#let-the-bot-reset-passwords)). If no admin can sign in, make a
link [on the server](../running-the-server/docker-compose.md#when-nobody-can-sign-in).

When someone leaves or loses a phone, block them instead of deleting them: open the menu beside them and
press **Block**. They are signed out everywhere at once and cannot sign in with a password, a passkey or
Google. Their access tokens, their own chat with the bot and push on their devices stop working, and the farm
no longer calls them for visits. Their roles, schedule and history stay. To let them back in, open the same
menu and press **Unblock**. They turn push on again themselves after they sign in.

- If the bot runs on an access token of the person you block, the bot stops too. The dialog names their
  tokens. Give the bot a token of someone else first.
- A group chat they connected keeps getting messages. The farm cannot take a person out of a chat, so
  remove them in the messenger yourself.
- You cannot block yourself or the last admin.

Adding people needs `users.manage`. It is as strong as being an admin, because whoever has it can give
themselves any role, so keep it to admins.

## Sign in with a passkey

With a passkey you sign in with the fingerprint, face or PIN of your phone or computer and type neither your
username nor your password. Your password keeps working.

1. Open **Your account**. On the **General** tab, under **Passkeys**, press **Add passkey**.
2. Give it a **Name** that says which device it is on, such as `Phone`, and type your **Current password**.
3. Press **Add passkey** and confirm on the device.

From then on, press **Sign in with a passkey** on the sign-in page.

Passkeys work only at the farm's [public address](../running-the-server/docker-compose.md#public-address),
which must start with `https://` and have a name, not an IP address. When the farm is open at another
address, such as the one on the local network, the sign-in page has no such button, and **Passkeys** links to
the right address. If the farm moves to another name, everyone adds their passkeys again.

If you lose a device, press **Remove** beside its passkey. A new password does not remove passkeys. Each
person can have up to 20.

## Next

[Add your printers](printers.md).
