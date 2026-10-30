# Permissions

Roles are named sets of permissions (Drupal-style). A user has every permission of every role they
hold. An API token has the permissions it was created with, narrowed to what its owner has now.

| Permission | Allows |
|---|---|
| `printers.view` | See printers, their places, their live state and temperature history, their host details, the names of their config files and their bed measurement history (`GET …/bed-measurements`, without the probed points), including the event stream; printer models, profiles and their pictures, and the settings a model, a profile or a printer overrides (`GET …/settings`). |
| `printers.operate` | Change a printer's mode, confirm checks ("checked") and mark plates cleared, also during a clearing hold. Linked chats of these users get every clearing hold announcement. Say "I'm going" to a visit (`POST /api/visit/on-my-way`), also from a linked chat. Taking it back (`DELETE`) needs no permission, so it still works after this one is gone. |
| `clearing.hold` | Put the farm on a clearing hold, change it and end it (`PUT` and `DELETE /api/hold`). While a hold lasts, everyone is told to leave finished prints on the beds and nobody is called to the farm; a plate cleared anyway is still recorded, and confirming checks still works. Granted to `admin`. Everyone with `printers.view` sees the hold. |
| `printers.manage` | Add, edit and delete printers, including their API keys and photos, the places they stand in, and printer models and profiles, including importing them from a printer database. Set the catalog settings (cooling time, offline delay, bed level check) of a model, a profile and a printer (`PUT /api/printer-models/{id}/settings`, `PUT /api/printer-profiles/{id}/settings`, `PUT /api/printers/{id}/settings`). Read a printer's config files and their backed-up versions and diffs, which may hold secrets such as API keys, and back them up on demand. |
| `notifications.view` | Read the notification centre. Read state is per person: marking notifications read applies to you only. An API token reads its owner's read state but cannot mark anything read. |
| `notifications.manage` | Delete every notification for everyone (`DELETE /api/notifications`). Granted to `admin`. |
| `tokens.own` | Create and revoke your own API tokens. |
| `channels.link` | For chat extensions such as the Telegram bot: redeem link codes, list every linked chat with its user's name and current permissions, list the visit reminders due for linked chats, say "I'm going" for a linked chat's user who has `printers.operate` and take it back, remove any link, report the bot account people link to (`PUT /api/channel-links/{channel}/bot`; everyone signed in reads it). Only the first report is used; a different username waits for `settings.manage`. |
| `settings.manage` | Change the farm-wide settings (`PUT /api/settings/farm`) and the GitHub token the server uses for printer database imports (`/api/settings/github-token`; the token is never sent back). See, accept or dismiss a different bot username a channel extension reported, and clear the bot (`/api/channel-links/{channel}/bot/pending`, `…/bot/accept`, `DELETE …/bot`). Everyone signed in reads the settings and changes their own overrides; an API token reads its owner's settings but cannot change them. |
| `users.manage` | Create, edit and delete users and give them roles. **Restricted.** |
| `roles.manage` | Create, edit and delete roles. **Restricted.** |

## Restricted permissions

`users.manage` and `roles.manage` are as strong as the `admin` role: someone with `users.manage` can
give themselves the `admin` role, and someone with `roles.manage` can add any permission to a role
they hold. Grant them only to people you would make admins.

## Lock-out protection

The manager refuses changes that would leave nobody able to manage users and roles:

- the `admin` role always keeps `users.manage` and `roles.manage`;
- the last user with the `admin` role cannot lose it or be deleted;
- built-in roles (`admin`, `operator`, `viewer`) cannot be deleted.

These requests answer `400` with the codes `admin_role_permissions`, `last_admin` and `builtin_role`
(`docs/api/errors.md`).

## Linked chats

A chat linked to a user (for example in Telegram) receives what that user may see, with their
current permissions. Link codes are therefore created only from a signed-in browser session, never
with an API token, so a narrow token cannot be turned into a chat with its owner's full rights.
