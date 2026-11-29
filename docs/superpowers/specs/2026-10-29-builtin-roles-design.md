# Built-in roles that can change: design

Status: designed with the owner on 2026-10-29, built on 2026-10-30. It was backlog item {12.4p} of the
main design (`2026-10-25-farm-manager-design.md`); the result is described in 6.2 to 6.2b there. The plan
is `docs/superpowers/plans/done/2026-10-30-builtin-roles.md`.

Before this was built, a fresh install created three roles (`admin`, `operator`, `viewer`). They could not
be deleted, their names were their identity, and a new permission reached them only when a migration added
it by hand, and only ever to `admin`. This design makes built-in roles ordinary roles that the owner can
edit and delete, makes upgrades deliver new permissions and new built-in roles without undoing the owner's
changes, and gives roles and permissions names that can be shown in several languages.

Values the owner did not rule on are marked **[default]** and listed in section 11.

## The choice

1. A role has a machine name that never changes and labels in several languages that can.
2. Built-in roles are a constant in the code: machine name, labels in every supported language,
   default permissions.
3. An upgrade only adds. It adds new default permissions to built-in roles that still exist and creates
   new built-in roles once. It never re-adds a permission the owner removed and never recreates a role the
   owner deleted.
4. The owner can edit and delete every built-in role except `admin`. Deleting asks first and says who is
   affected. A "Restore defaults" action brings a deleted or changed built-in role back.
5. `admin` is the one role with an `is_admin` flag. It holds every permission, hides its permission
   editor, cannot be deleted, and only its labels can change.
6. Permissions have labels in several languages too.
7. The last user with the `admin` role cannot be deleted or blocked.

## 1. Role identity and labels

- `roles.name` stays the primary key and becomes the machine name. Users, API tokens, chat extensions and
  later migrations refer to it. It is never renamed. There is no rename action.
- A new column `roles.labels` (`jsonb`) holds the display names by locale, for example
  `{ "en": "Operator", "uk": "Оператор" }`. The default is `{}`.
- The edit form shows one input per supported language. Filling in all of them is allowed and filling in
  none is allowed. An empty input means "use the default".
- A label is shown in this order: the label in the viewer's language, the label in the farm's language,
  the machine name. For a built-in role, each language first looks at the stored label and then at the
  label in the code constant (section 2), so an untouched built-in role is translated by the catalogs and a
  language added later shows up without a migration.
- **Machine names of new roles** are made as in Drupal. The create form has a "Machine name" field that
  fills itself from the label while the owner types (transliterated, lower case) and can be edited until
  the first save. After that the field is locked. The format is a letter followed by letters, digits and
  underscores, 32 characters at most **[default]**. A new role needs at least one label **[default]**.
- Roles that exist today keep their names as machine names, whatever those names look like. Their labels
  start empty, so they are shown by machine name until someone fills them in. The format rule applies to
  new roles only.

Example: the owner creates a role for people who only watch the cameras and types the label
"Camera watchers". The form proposes `camera_watchers`. The owner leaves it, saves, and later adds the
Ukrainian label. The machine name stays `camera_watchers` for as long as the role exists.

## 2. Built-in roles in the code

The code holds one constant that lists the built-in roles. Each entry has:

- the machine name;
- a label for every supported language (a test fails when a language is missing, in the spirit of
  `pnpm i18n:check`; adding a language means adding its labels here);
- the default permissions, which are the full list for the entry's current version;
- the `is_admin` flag, true only for `admin`.

Today the constant lists `admin`, `operator` and `viewer`. The kiosk design adds `kiosk` with
`printers.view`, `printers.operate` and `notifications.view`. Any later feature that wants a built-in role
adds an entry to the constant. It needs no migration of its own.

A role is built-in when its machine name is in the constant. The `roles.builtin` column goes away.

## 3. The administrator role

- `roles.is_admin` (`boolean`, default false) is true only for `admin`. The code sets it. No screen or
  endpoint changes it.
- A user with an `is_admin` role holds every permission the farm knows, including permissions added by
  later versions and by extensions. The stored permission list of that role is ignored, and the roles page
  hides its permission editor.
- The role cannot be deleted. Its machine name cannot change. Only its labels can be edited.
- A kiosk can never hold an `is_admin` role. The kiosk dialog does not offer such roles, and the server
  answers `400 admin_role_protected` when a request gives one to a kiosk, on create or when its roles
  change. Every other role a kiosk holds is still cut to the permissions a kiosk may hold (kiosk design,
  section 1).

Because `admin` holds everything, new permissions such as `kiosks.manage` reach it without any migration.
The migrations that did this by hand (`settings.manage`, `channels.link`, `notifications.manage`,
`clearing.hold`) stay as they are.

## 4. Permission labels

- Each permission has a label and a short hint in every supported language. The core's permissions get
  them from the message catalogs, keyed by the permission name. Adapters and extensions declare their
  permissions (6.2) with labels and hints for the languages they support.
- The role editor shows the label with the machine name (`printers.operate`) in small mono type next to it.
  The label is picked in the same order as for roles: viewer's language, farm's language, the permission
  name **[default]**.

## 5. Delivery: fresh installs and upgrades

The server keeps a record of what it has already delivered, so it can tell "the owner removed this" from
"this is new". The record is a JSON value under the key `builtin_roles` in `system_state`, shaped as
`{ "<role>": ["<permission>", ...] }` **[default]**.

On a fresh install, every role in the constant is created with its default permissions, and the record
lists all of them.

On every start, after migrations, the server compares the constant with the record:

- A built-in role that is missing from the record is new. If no role with that machine name exists, the
  server creates it with its default permissions. If one exists (an owner-made role that happens to
  share the name), the server leaves it alone and counts it as delivered **[default]**. Either way the
  role is added to the record.
- For a built-in role that is in the record, each default permission missing from the record is new. If
  the role still exists, the server adds the permission to it. If the role was deleted, nothing happens.
  Either way the permission is added to the record.
- Nothing is ever removed from a role, and a permission that is in the record is never added again.

The same step runs again on every start and does nothing when nothing changed.

Example: the owner has removed `printers.operate` from `operator`, deleted `viewer`, and renamed the labels
of `admin`. A new version adds the permission `printers.clear` to the defaults of `operator` and `viewer`
and adds the built-in role `kiosk`. After the upgrade `operator` has `printers.clear` and still lacks
`printers.operate`. `viewer` is still gone. `kiosk` exists, once.

Upgrading an install that predates this design: a migration adds `labels` and `is_admin`, sets `is_admin`
on `admin`, drops `builtin`, and fills the record with the defaults of that version for the built-in roles
that exist. Nothing the owner removed earlier comes back, and `kiosk` arrives with the kiosk feature
through the rule above.

## 6. Editing and deleting

- Anyone with `roles.manage` can edit labels and permissions of any role except for the permission list of
  `admin`, and can delete any role except `admin`.
- Deleting asks first. The dialog names the effect: "2 users and 1 kiosk have this role. Mina will be left
  without a role and will see nothing until someone gives them another." The button is red and says
  "Delete role" **[default]**. The role data for the dialog (`userCount`, `kioskCount`) comes with
  the role in the API **[default]**.
- Deleting a role used by someone is allowed. The role is removed from its users, as the database does
  today. A user with no roles can sign in and sees nothing but their own account. API tokens narrow
  themselves, because they are always cut to their owner's current permissions.
- Deleting a built-in role does not touch the record, which is why the upgrade does not bring it back.

## 7. Restoring

The roles page lists built-in roles that were deleted in a block "Deleted built-in roles", each with a
"Restore" button. Every other built-in role, except `admin`, has "Restore defaults" in its menu.

- "Restore" on a deleted role creates it again with the default permissions and labels from the code.
- "Restore defaults" on an existing role asks first, then replaces its permissions with the defaults and
  clears its stored labels.
- In both cases the record is updated to the defaults of the running version. Users who held a deleted
  role do not get it back. They have to be given the role again.
- Both actions need `roles.manage`.
- Creating a role by hand with the machine name of a deleted built-in role is an ordinary create. From then
  on the role counts as that built-in role **[default]**.
- Clearing a label input on any role, `admin` included, returns that language to the default.

## 8. Lock-out rules

- `admin` cannot be deleted and keeps every permission, so nobody can lock the farm out of user and role
  management by editing it. Its permission list cannot be edited.
- The last user with the `admin` role cannot lose the role, be deleted or be blocked. User blocking does
  not exist yet (backlog, {12.4w}); the rule is written now so it holds when blocking arrives. Kiosks
  never hold `admin` (section 3), so the rule counts people only and needs no kiosk exclusion.
- The two older codes go away: `admin_role_permissions` (nothing can remove permissions from `admin`) and
  `builtin_role` (built-in roles other than `admin` can be deleted). One new code, `admin_role_protected`
  (400), covers deleting `admin`, editing its permissions and giving it to a kiosk **[default]**.
  `last_admin` stays.

## 9. API and data

- `roles`: `name` (machine name), `permissions`, `labels`, `is_admin`. The `builtin` column is dropped.
  The migration describes the new columns with `describeTable`, and `pnpm docs:schema` regenerates
  `docs/schema.md`.
- `GET /api/roles` returns each role with `name`, `labels`, `permissions`, `isAdmin`, `builtin` (computed
  from the constant), `userCount` and `kioskCount`. For `admin`, `permissions` lists everything the farm
  knows.
- `POST /api/roles` creates a role; a machine name in use answers `name_taken`. `PUT /api/roles/{name}`
  changes a role that exists: labels, and for roles other than `admin` the permissions (owner ruling,
  2026-10-30). `DELETE /api/roles/{name}` deletes a role.
- `POST /api/roles/{name}/restore` restores a built-in role as described in section 7 **[default]**.
- The permission registry gains labels and hints per locale, and the API returns them so extensions can
  show them. `docs/api/permissions.md` and `docs/api/errors.md` are updated with the change.

## 10. Effect on other designs

- The kiosk design says the `kiosk` role "follows today's rules for built-in roles" until this lands.
  After this design, `kiosk` is an ordinary built-in role: it arrives through section 5, the owner can
  edit and delete it, and the Kiosks tab must cope with it being gone (the kiosk dialog then has no
  role pre-ticked). `kiosks.manage` reaches `admin` through section 3.
- The user form lists roles from the API, not from a fixed list of names. The constant
  `BUILTIN_ROLES` in the web app goes away.
- Out of scope, and in the backlog: password reset, two-factor sign-in, passkeys, blocking users, changing
  your own password in the account, and profile fields ({12.4t} to {12.4y}). Revisiting the matrix of
  default permissions stays with {12.4m}.

Tests to write first: the upgrade step against the example in section 5 (removed permission not re-added,
deleted role not recreated, new role created once, name collision left alone, second run does nothing);
every built-in role has a label in every supported language; `admin` cannot be deleted or have its
permissions edited; delete and restore of a built-in role; label fallback order; the last-admin rule.

## 11. Values the owner did not rule on

1. The machine name format (a letter, then letters, digits and underscores, 32 characters at most).
2. A new role needs at least one label.
3. The permission label fallback order (viewer's language, farm's language, the permission name).
4. The record of delivered permissions lives in `system_state` under `builtin_roles`.
5. An owner-made role that shares the machine name of a new built-in role is left alone and counts as
   delivered.
6. The new error code is `admin_role_protected`; `admin_role_permissions` and `builtin_role` are removed.
7. The role response carries `userCount` and `kioskCount`, and the delete dialog's wording and red button.
8. The endpoint `POST /api/roles/{name}/restore`.
9. A role created by hand with the machine name of a deleted built-in role counts as that built-in role.

## 12. What the plan fixed

All nine values in section 11 kept their defaults. The plan also settled these points, which the design left
open:

1. Machine names are lower-case ASCII (`^[a-z][a-z0-9_]{0,31}$`). The design said "letters"; the form lowers
   case anyway and the old role names were lower case.
2. A label is at most 80 characters. `PUT /api/roles/{name}` replaces the whole label map, so a cleared
   input is simply absent.
3. The `admin` entry in the constant has an empty permission list, because the flag makes the list
   irrelevant.
4. Two codes beyond `admin_role_protected`: `invalid_role` (400, a bad machine name or no label) and
   `role_not_found` (404, restoring a name that is not built-in). Removing `admin_role_permissions` and
   `builtin_role` breaks the rule that error codes never change once released. That is deliberate.
5. `PUT /api/roles/admin` with a `permissions` field is refused even when the list is the same.
6. `GET /api/roles` can be read with `users.manage` or `roles.manage`, since the two are equally strong.
   Writing stays with `roles.manage`. Merging the two permissions is not part of this work.
7. The migration records a literal copy of that version's default lists, so later changes to the constant
   arrive through delivery.
8. `userCount` leaves out kiosk accounts. `kioskCount` comes from a function the kiosk work wires in, and is
   0 until then.
9. The delete dialog names the people left without a role only when the viewer has `users.manage`.
10. In the permission matrix the `admin` column is one "Holds every permission" cell.
11. Core permission labels live in the web catalogs. `GET /api/permissions` carries texts only for
    permissions declared by extensions, and nothing declares one yet.
12. Owner ruling of 2026-10-30: a kiosk can never hold an `is_admin` role. The kiosk dialog does not offer
    one and the server answers `400 admin_role_protected`. This replaces the earlier rule that capped a
    kiosk's `admin` role (section 3).
