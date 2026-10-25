# Permissions

Roles are named sets of permissions (Drupal-style). A user has every permission of every role they
hold. An API token has the permissions it was created with, narrowed to what its owner has now.

| Permission | Allows |
|---|---|
| `printers.view` | See printers and their live state, including the event stream. |
| `printers.operate` | Change a printer's mode and confirm checks ("plate cleared", "checked"). |
| `printers.manage` | Add, edit and delete printers, including their API keys. |
| `notifications.view` | Read the notification centre. |
| `tokens.own` | Create and revoke your own API tokens. |
| `channels.link` | For chat extensions such as the Telegram bot: redeem link codes, list every linked chat with its user's name and current permissions, remove any link. |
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

These requests answer `400` with an error message.

## Linked chats

A chat linked to a user (for example in Telegram) receives what that user may see, with their
current permissions. Link codes are therefore created only from a signed-in browser session, never
with an API token, so a narrow token cannot be turned into a chat with its owner's full rights.
