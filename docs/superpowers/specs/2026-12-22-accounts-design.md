# Accounts: renaming, blocking, password reset and passkeys

Date: 2026-12-22. Covers {12.4t}, {12.4v} and {12.4w} of the
[main design](2026-10-25-farm-manager-design.md), and renaming a user, which had no number. The owner asked
for these without a design interview, so every choice here is the builder's unless it says otherwise. The
ones with a real trade-off are in section 6.

Two-factor codes ({12.4u}) are not part of this.

## 1. Today

- `PATCH /api/users/{id}` takes a password and roles. A username is set once, when the user is made.
- A person who should lose access has to be deleted, which also deletes their schedule, linked chats and
  settings.
- Someone who forgot their password waits for a person with `users.manage`, who types a new one for them. When
  nobody with that permission can sign in, only the database is left.
- People sign in with a password or a linked Google account.

## 2. Renaming a user

`PATCH /api/users/{id}` also takes `username`. Names are unique, so a name in use answers 400 `name_taken`,
and two renames at once cannot both win: the database's unique index decides. Spaces around the name are
dropped.

Everything that belongs to a person is stored by their id: runs, notifications, shifts, chats, sessions and
tokens. All of it follows the rename, and the person stays signed in. They use the new name the next time they
sign in.

Some records also keep the name as it was when something happened, such as who set a print block or who said
"I'm staying until 23:00". Those keep the old name. They are a record of that moment, and the id next to the
name still points at the same person.

The log export hides usernames by looking up the names the farm knows. A renamed person's old name would slip
through in older lines, so the log book remembers it. The book lives in memory and a restart empties it, so
nothing has to be stored for this.

Presence at each location is kept in memory with names, so a rename drops it.

## 3. Blocking a user

### 3.1 What a block is

`users.blocked_at` and `users.blocked_by_id`. Set, the person is blocked; empty, they are not. Roles,
schedule, chats, tokens and settings stay as they were, so unblocking gives back what the person had, except
their sessions.

`POST /api/users/{id}/block` and `POST /api/users/{id}/unblock`, both with `users.manage`. Doing either twice
changes nothing. Refused:

- 400 `cannot_block_self`;
- 400 `last_admin` for the last user with the `admin` role who is not blocked. The same count now ignores
  blocked admins when a role is taken away or a user deleted, or the farm could be left with blocked admins
  only;
- 404 `user_not_found` for a kiosk, as with every other change to a user.

### 3.2 What stops

One rule does most of the work: a blocked user has no permissions, wherever the farm asks. `getUser` answers
an empty list for them, so presence, visits, notifications and chat buttons all leave them out through the
checks they already make. On top of that:

| Way in | When blocked |
|---|---|
| Password | refused with the same answer as a wrong password |
| Google | sent back to the sign-in page with "This account is blocked" |
| Sessions | deleted at the moment of the block; open event streams and camera streams close |
| API tokens, slicer addresses | refused from the next request; they work again after unblocking |
| Private chats with the bot | treated as not linked; linked again by themselves after unblocking |
| Push on their devices | ends with the sessions; turned on again by the person after unblocking |
| Codes for linking a chat | deleted |
| "I'm on my way" | the open one ends, so the farm calls others again |

The password answer says nothing about the block on purpose. It would tell someone who tries leaked passwords
that this one is right. Google has already proved who the person is, so there the page can say it.

### 3.3 Group chats

A group chat hangs on the link of whoever connected it, and its messages follow that person's permissions. If
a block silenced the group, a farm could stop hearing about failed prints because the person who set the group
up in spring has left. So a group chat keeps working after a block, with the permissions its linker's roles
give. A blocked person's own presses in the group are refused, because a press is judged by the presser's
private chat.

The farm cannot remove anyone from a Telegram group. The block dialog names the group chats the person linked
and says to remove them from the chat in the messenger.

### 3.4 The dialog

Blocking asks first, in the way deleting does. The dialog says what stops and names two things that are easy
to miss: the person's API tokens by name, since the Telegram bot may run on one of them, and the group chats
of 3.3. They come from `GET /api/users/{id}/access` (`users.manage`).

A blocked user stays in the list with a "Blocked" mark under the name. The row's delete button becomes a
menu, like the one of a role, with Block or Unblock and Delete, so the row stays narrow on a phone.
Unblocking does not ask.

### 3.5 Schedule

A blocked person's weekly schedule and exceptions stay stored. The schedule pages leave them out of the people
to plan, as they are no longer someone the farm can count on.

## 4. Password reset

The farm has no mail server, and asking for one would leave most small farms without a reset. A farm does
have a bot people already talk to, an administrator, and a shell on the server. Each gives the same thing: a
one-time link.

### 4.1 The link

`{address}/reset-password#{token}`. The token is random (256 bits), only its SHA-256 is stored, and it works
once. It sits after `#`, so it never reaches the server's access log, a proxy or a messenger that opens links
to draw a preview.

The page behind the link shows whose password it is and asks for the new one. Saving it:

- ends all of the person's sessions, everywhere;
- keeps API tokens, as changing a password does (main design 6.3a);
- clears the sign-in lock for that name and address, so the person can sign in at once;
- leads to the sign-in page. It does not sign in by itself.

A person has one link at a time: a new one replaces the one before it. A link also stops working when the
password changes in another way and when the person is blocked.

An unknown, used or expired link, and a link of a person who was blocked since, get one answer: 400
`invalid_reset_link`. Failures count against the address in the sign-in limits.

### 4.2 From the chat

The person writes `/password` to the farm's Telegram bot, in their own linked chat, and gets a link that works
for 15 minutes. The bot asks the server for it: `POST /api/channel-links/{channel}/{address}/password-reset`.

The request starts in the chat and never on the sign-in page. The sign-in page only explains what to do, the
same for everyone, so it cannot be used to find out which accounts exist or to flood someone's chat.

In a group the command answers that it works in a private chat only. A chat that is not linked gets the usual
"link this chat" answer. At most 3 links an hour for a person.

This hands the bot's token a new power: whoever holds the token can reset the password of anyone with a linked
chat, admins included. So it needs a permission of its own, `passwords.reset`, which no existing token has.
Until an administrator makes the bot a token with it, `/password` answers that the farm has not turned this
on and points to an administrator.

The link needs the farm's public address (the setting or `PB_WEB_URL`). Without one the bot says so.

Plain text in a private chat is a question to the AI (ask-the-farm spec), and the link sits in that same chat.
So the server answers `secret` to a question with a link or a token in it and sends nothing to the AI. This
holds for the app and for every channel.

### 4.3 From an administrator

"Password link" in the menu beside the user (`POST /api/users/{id}/password-reset`, `users.manage`). The
link is shown once with a copy button and works for 1 hour. The administrator never learns the password.
Typing a new password for someone stays possible. A blocked user gets 400 `user_blocked`.

### 4.4 From the server

For when nobody can sign in:

```bash
docker compose exec app node packages/api/src/reset-password.ts whiskers
```

It prints a link that works for 1 hour. Without a name it lists the people who hold the `admin` role. It needs
the server's environment and the database and works with the server running or stopped. Without a public
address it prints the path and says to put the farm's address in front.

Whoever can run it can already read and change the database, so it opens nothing new.

## 5. Passkeys

A passkey signs a person in with the fingerprint, face or PIN of their device, with no username and no
password. Password sign-in stays, and so does Google.

### 5.1 Where they can work

Browsers allow passkeys only on a page opened over HTTPS under a host name (or on `localhost`), and tie each
passkey to that host name. The farm takes the name from its public address (`PB_WEB_URL` or the setting),
never from the request, which a client can forge.

| Public address | Passkeys |
|---|---|
| `https://farm.catfarm.example` | work |
| `http://localhost:8080` | work, for trying them out |
| not set | no: set the public address first |
| `http://…` | no: the farm needs HTTPS |
| `https://192.0.2.10` | no: an IP address cannot hold passkeys |

The account page always shows the Passkeys section. Where they cannot work it says which of these is the
reason. When they can work but the page is open at another address, such as the LAN one, it says so and links
to the right one. The sign-in page shows the button only where it would work.

When the public address moves to another host name, old passkeys stop working. Each passkey remembers its host
name, and one of another name is marked on the account page.

### 5.2 Adding one

Under **Your account**, from a signed-in session of a person. The person types their current password, if the
account has one. A passkey outlives the session that made it, so a laptop left open for a minute must not be
enough to add one.

The person names the passkey ("Phone"); 20 at most for each person. The list shows when each was added and last
used, and removes one after a question. Someone without a password and Google cannot exist, so removing the
last passkey never locks anyone out. A new password leaves passkeys alone: the person removes the one of a
lost device, and an admin blocks the person.

### 5.3 Signing in

"Sign in with a passkey" on the sign-in page. The browser offers the passkeys it has for the farm; the server
finds the person by the passkey. The device must check the person (user verification is required), as the
passkey stands in for the password.

Challenges are random, live in the server's memory for 5 minutes, work once and are tied to the browser by a
cookie, as sign-in with Google does. A failure counts against the address in the sign-in limits. A blocked
person is told that the account is blocked, as with Google.

A signature counter that goes backwards means a copied passkey, and the sign-in is refused. Synced passkeys
always report 0, which is fine.

### 5.4 Library and data

`@simplewebauthn/server` and `@simplewebauthn/browser` (MIT, maintained, no native code). The browser part
loads on demand, so the sign-in page stays small.

Table `passkeys`: id, the device's credential id (unique), user (deleted with them), public key, counter, transports, host name,
name, added, last used. A public key is no secret.

## 6. Choices with a trade-off

Each goes to the owner as a question in its pull request. Until answered, this is what is built.

1. A group chat linked by a blocked person keeps working (3.3).
2. The bot can hand out reset links only with a new token that has `passwords.reset` (4.2).
3. Adding a passkey asks for the current password (5.2). Linking Google does not ask today.
