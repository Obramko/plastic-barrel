---
title: Set up Google
description: "How to let people sign in with their Google accounts and get the farm's notifications in Google Chat: the farm's public address, a Google Cloud project with an OAuth client and a Chat app, the farm's Google settings, linking accounts and new users."
---

# Set up Google

At the end of this page people can sign in to the farm with their Google account instead of a password,
and the farm's Google Chat bot sends them notifications with buttons in Google Chat. If you allow it, new
people from the farm's Google Workspace domain also get an account on their first sign-in, and you give
them a role.

You set it up once, as an admin, in one Google Cloud project. Sections 1 to 9 set up sign-in and
section 10 the Chat bot; each works without the other. After that, each person links their own Google
account and their own chat. Passwords keep working either way, and a farm can skip this page.

You need:

- the address people open the farm at, with HTTPS, such as `https://farm.catfarm.example`. Google sends
  people back only to an HTTPS address. [Running a farm with Docker Compose](../running-the-server/docker-compose.md#https)
  says how to give the farm one;
- the farm's Google Workspace account, to create the Google Cloud project with;
- the `settings.manage` permission for the farm's settings; admins have it.

## 1. Set the farm's public address

The farm makes the addresses Google needs from its public address.

1. Open **Farm settings**. On the **General** tab, fill in **Public address**: the whole address with
   `https://` and no slash at the end, such as `https://farm.catfarm.example`.
2. Press **Save farm settings**.

If the field is greyed out and says the server's environment sets it, the address is already set as
`PB_WEB_URL` for the server ([Public address](../running-the-server/docker-compose.md#public-address)).
Check that it is the address people open the farm at; to change it, change `PB_WEB_URL` and restart the
server.

While the public address is empty, sign-in with Google stays off.

## 2. Copy the redirect address

1. Open **Farm settings**, then **External services**, then **Google**.
2. Under **Addresses for Google Cloud**, find **Redirect address of the OAuth client**, such as
   `https://farm.catfarm.example/api/auth/google/callback`. Press **Copy** beside it. You paste it into
   Google Cloud in step 5.

The second address, **HTTP endpoint address of the Google Chat app**, is for the Google Chat bot in
section 10. You do not need it for sign-in.

## 3. Create a Google Cloud project

1. Open the Google Cloud console and sign in with the farm's Google Workspace account.
2. Create a project, for example "Cat farm".

## 4. Set up the Google Auth Platform

In the new project, open **Google Auth Platform** and fill in three pages.

1. **Branding**: the app's name, such as "Cat farm". People see it when Google asks them to sign in.
2. **Audience**: choose the user type.
   - **Internal** lets only the accounts of the farm's Workspace organisation sign in. Choose it when
     everyone who works with the farm has an account there.
   - **External** lets any Google account reach the farm's sign-in. Set its publishing status to **In
     production**. The farm still lets in only accounts that are linked to a farm user, and new users from
     the domains you list in step 6.
3. **Data access**: add the scopes `openid`, `email` and `profile`, and no others. With only these scopes
   Google does not need to verify the app, and you need no list of test users.

## 5. Create the OAuth client

1. In **Google Auth Platform**, open **Clients** and press **Create client**.
2. For the application type, choose **Web application**. Give it a name, such as "Cat farm".
3. Under the authorised redirect URIs, add the redirect address you copied in step 2. It must match the
   farm's address exactly.
4. Create the client. Google shows its **Client ID** and **Client secret**. Keep both for the next step.

## 6. Turn on sign-in with Google in the farm

1. Open **Farm settings**, then **External services**, then **Google**.
2. Under **Sign in with Google**, paste the **Client ID** and the **Client secret**.
3. To let new people in on their first sign-in, tick **Allow new users to sign in** and fill in
   **Workspace domains**, such as `catfarm.example`. Separate several domains with commas. Section 8 says
   what happens to these people.
4. Press **Save Google settings**.

![The Google section of Farm settings: the addresses for Google Cloud, sign-in with Google turned on, the client ID, a saved secret, new users from catfarm.example, and Google Chat with a saved key and a reachable bot](../../screenshots/en/google-settings.png)

The line under **Sign in with Google** says **On** when everything is in place. While something is
missing it says **Off** and names it, such as "Not set: the client secret".

The farm keeps the client secret on the server and never shows it again. The page shows the day it was
saved, with **Replace** and **Remove**. Removing it turns sign-in with Google off until you save a new
one; passwords keep working.

The sign-in page now shows **Sign in with Google** under the password form.

![The sign-in page with the password form, Sign in with Google and Kiosk mode](../../screenshots/en/sign-in-google.png)

## 7. Link your Google account

Each person links their own Google account once, while signed in with their password.

1. Open **Your account**. On the **General** tab, the **Google** section says **Not linked**.
2. Press **Link Google** and choose your Google account at Google. The farm brings you back to your account
   page with "Your Google account is linked."
3. From now on, press **Sign in with Google** on the sign-in page.

![The Google section of the account page with whiskers@example.com linked and the Unlink button](../../screenshots/en/account-google.png)

The **Google** section shows only while the farm offers sign-in with Google, or when your account already
has a Google account linked.

A Google account links to one farm account only. If another farm account has it already, the page says
so. Admins see each person's Google address under their name on the **Access** page.

Someone who presses **Sign in with Google** with an account that is not linked comes back to the
sign-in page with "The Google account ginger@example.com is not linked to any farm account. Sign in with
your password and link Google on your account page." Section 8 is the exception.

## 8. New people and their roles

With **Allow new users to sign in** ticked, a person gets a farm account on their first sign-in with
Google when:

- their Google account is not linked to anyone on the farm;
- it belongs to one of the **Workspace domains**, such as `pumpkin@catfarm.example`;
- Google has checked the address.

A personal Google account belongs to no Workspace domain, so it never gets an account this way. Give that
person an account on **Access** and let them link Google as in section 7.

The new account's username is the part of the address before `@`: `pumpkin`. If the farm already has a
`pumpkin`, it becomes `pumpkin-2`, and so on.

A new account has no roles, so the person sees only this: "Your account is created. The farm's admin has
not given you a role yet, so there is nothing to see here. The admins have been told." with **Sign out**.

Admins see the number of people waiting beside **Access** in the menu. To give a role:

1. Open **Access**. The person shows **Waiting for a role** in the **Roles** column.
2. Press the pencil beside their name, tick one or more **Roles** and press **Save**.

Once they have a role, they see what it allows. Giving roles needs `users.manage`; admins have it.

## 9. Unlink Google, and passwords

**Unlink** in the **Google** section of your account page removes the link. It asks for no password. You
can link the same or another Google account again later.

An account that Google sign-in created has no password, and unlinking Google would leave it with no way
to sign in. **Unlink** then says "Set a password first, or you will have no way to sign in." with a link
to the **Password** tab.

To set a first password:

1. Open **Your account**, then the **Password** tab. It says your account has no password yet.
2. Fill in **New password** and **Repeat the new password**, at least 8 characters.
3. Press **Set a password**.

From then on you can sign in either way.

## 10. Set up the Google Chat bot

The bot is the farm's Chat app. It sends each person's notifications to their direct message with the app,
with the same buttons as the Telegram bot, and reads the same commands. Google Chat for a farm that runs
its own server needs a Google Workspace Business or Enterprise account, and the app reaches only the people
of the farm's own Workspace organisation.

The bot needs the farm's public address (section 1) and runs as the `google-chat` service next to the
server ([Running a farm with Docker Compose](../running-the-server/docker-compose.md#google-chat) says how
to start it).

### Turn on the Chat API

In the farm's Google Cloud project, open **APIs & Services**, then **Library**, find **Google Chat API**
and press **Enable**.

### Configure the Chat app

Open the Google Chat API's **Configuration** page and fill it in:

1. **App name**, **Avatar URL** and **Description**: what people see in Google Chat, such as "Cat farm".
2. Under **Interactive features**, turn on **Enable interactive features** and **Join spaces and group
   conversations**.
3. Under **Connection settings**, choose **HTTP endpoint URL** and paste the **HTTP endpoint address of
   the Google Chat app** from the farm's **Google** page, such as
   `https://farm.catfarm.example/ext/google-chat/events`.
4. Under **Authentication Audience**, choose **HTTP endpoint URL**. The bot checks that every request
   was signed by Google for exactly this address, and refuses any other.
5. Under **Commands**, add a slash command for each line of the table below, with the same name and
   command ID. They give people the list of commands when they type `/`. The bot also reads a command
   that is not listed, typed as text.
6. Under **Visibility**, make the app available to the people and groups of the farm's organisation who
   should use it, or to everyone in it.
7. Press **Save**.

| Command | Command ID | Description |
|---|---|---|
| `/status` | 1 | Printer states |
| `/help` | 2 | What this bot does |
| `/link` | 3 | Link this chat: /link CODE |
| `/unlink` | 4 | Stop the messages in this chat |
| `/confirm` | 5 | Starts that wait for a confirmation |
| `/quiet` | 6 | Do not disturb for a while, or see your quiet hours |
| `/leaving` | 7 | I am leaving the farm |
| `/break` | 8 | I take a break until a time |
| `/staying` | 9 | I stay until a time |
| `/coming` | 10 | I come at a time |
| `/dropby` | 11 | I drop by |
| `/skip` | 14 | I skip part of a day |

Command IDs 12 and 13 are not used. If your Chat app still lists `/free` and `/busy` under them, delete
both: the bot no longer reads them.

### Create the service account and its key

The bot writes to people on its own, through a service account. The farm keeps its key and gives the bot
a token that lasts an hour, so the key never leaves the server.

1. In the Google Cloud project, open **IAM & Admin**, then **Service accounts**, and press **Create
   service account**. Give it a name, such as "farm-bot". It needs no role.
2. Open the new account, then **Keys**, press **Add key**, then **Create new key**, choose **JSON** and
   press **Create**. The browser saves the key file.
3. On the farm, open **Farm settings**, then **External services**, then **Google**. Under **Google
   Chat**, press **Choose the key file** and pick the file you saved.

The page then shows the service account's email and the day the key was saved, with **Replace file** and
**Remove**. The farm keeps the key encrypted and never shows it again; delete the downloaded file once it
is saved. **Remove** stops the bot's messages until you save a new key.

The line under **Google Chat** says **The bot is reachable** and when Google last reached the bot, once a
person has written to it. While it says **Waiting for Google**, no request from Google has reached the
bot yet: compare the HTTP endpoint address in the Chat app's configuration with the one on the farm's
page. **Off** names what is missing, such as "Not set: the service account key".

### Add the bot to the team's space

The bot keeps a thread a day in the team's space, with when to go, the day's visits and who will be
there ([Work from the chat bot](../daily-work/chat-bot.md#the-day-thread-in-a-google-chat-space)).

1. In Google Chat, open the space, such as "Cat farm", then its menu, **Apps & integrations**, and add
   the farm's app.
2. The bot writes "Connect this space to the farm." with **Connect**. Press it, sign in to the farm if
   asked, and press **Connect** on the page. The space then gets what you may see, and you become the
   person who linked it.
3. On the farm's **Google** page the space appears under **Linked spaces**, with **Configure** for its
   settings.

`/link CODE` sent in the space links it too, with a code from your account page.

### Link your chat

Each person links their own direct message with the app once.

1. In Google Chat, find the farm's app by its name and send it any message.
2. The bot answers "I don’t know who you are on the farm yet." with a **Connect to the farm** button.
   Press it, sign in to the farm if asked, and press **Connect**.
3. The bot writes "Done. Notifications for Luna, Mittens and Tiger will come here."

A link code works too: open **Notification settings**, then **My channels**, press **Get a link code**
under **Google Chat** and send `/link CODE` to the app. The same panel lists the linked chat with **Send
notifications here**. [Work from the chat bot](../daily-work/chat-bot.md) describes what the bot sends
and what its buttons do; [Choose what reaches your chats](../daily-work/notification-settings.md) says
which of them come, and how.

## Behind Cloudflare Access or another sign-in gate

If the farm's address sits behind Cloudflare Access or another gate that asks people to sign in before
they reach the farm, sign-in with Google still works. The browser that comes back from Google is the
person's own, and it already carries their access through the gate.

Google Chat cannot sign in at such a gate. Make the gate let the path `/ext/google-chat/events` through
without its own sign-in, such as with a Bypass policy for that path in Cloudflare Access. The bot checks
Google's signature on every request itself.

## When it does not work

- "Sign in with Google did not finish. Try again.": the attempt took longer than 10 minutes, or it
  ended in another browser than it started in. Start again from the sign-in page.
- Google shows an error instead of its sign-in: compare the redirect address in the OAuth client with
  the one on the farm's **Google** page. They must match exactly. If the farm's public address changed,
  copy the new redirect address into the client.
- "Too many failed attempts. Wait a few minutes and try again.": sign-ins with Google count toward the
  same limit as wrong passwords
  ([Failed sign-ins](../running-the-server/docker-compose.md#failed-sign-ins-and-client-addresses)).
- The Chat app says it is not responding: the `google-chat` service is not running, or a gate in front of
  the farm stops Google. `docker compose logs google-chat` says why it refused a request, such as a
  wrong audience when the farm's public address and the Chat app's HTTP endpoint differ.

## Next

[Send files from a slicer](slicer-address.md).
