# Built-in roles that can change Implementation Plan

Status: backlog ({12.4p}), not started.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Built-in roles become ordinary roles with a fixed machine name and labels in several languages. An
upgrade only adds (new permissions, new built-in roles). The owner can edit and delete every built-in role
except `admin`, and restore them. `admin` holds every permission by flag, not by list.

**Architecture:** The built-in roles are a constant in `@plastic-barrel/core`. A pure function compares the
constant with a record of what was already delivered (`system_state` key `builtin_roles`) and says what to
create and what to add. `AccountRepository` applies the plan in one transaction at every start, after
migrations. `roles.builtin` is replaced by `roles.is_admin` and `roles.labels`; "built-in" is computed from
the constant. The roles page is reworked around labels, a delete dialog with counts, and restore actions.

**Tech Stack:** TypeScript, Fastify + TypeBox, Kysely on PostgreSQL, React 19 with TanStack Query, React
Aria Components, Lingui, Vitest.

**Spec:** `docs/superpowers/specs/2026-10-29-builtin-roles-design.md` (main spec {12.4p}; it replaces the
rule in 6.2). Also read `docs/api/permissions.md` and `docs/superpowers/plans/done/2026-10-29-kiosk-mode.md`
(Task 2).

## Global Constraints

- Domain code never reads the system time; take a `Clock` (`tools/biome/no-direct-time.grit`).
- Every new column gets a description through `describeTable` in its migration; run `pnpm docs:schema` and
  commit `docs/schema.md`.
- After any API schema change run `pnpm api:generate` and commit `packages/sdk/openapi.json` and the
  generated types.
- Every UI string goes through Lingui; `pnpm i18n:extract`, fill every `uk` message (formal «ви»), and
  `pnpm i18n:check` passes. No `ru` anything, including in label maps: the only label keys are `LANGUAGES`
  from `@plastic-barrel/core`.
- Examples, fixtures and seed data use cats and cat toys only: roles such as `camera_watchers`, users Mina
  and Socks, printers Luna, Whiskers and Oreo, a kiosk named "Farm screen".
- UI work goes through the `better-design` skill (principles before, review rules after), on our own tokens
  and React Aria Components. Never commit the skill's kits.
- Write the failing test first. `pnpm db:up` before database tests.
- Commits: Conventional Commits, one logical change each, ending with
  `Co-Authored-By: Claude <noreply@anthropic.com>`. `pnpm check` before each commit.
- Values from the spec: machine name is a letter followed by letters, digits and underscores, 32 characters
  at most **[default]**; a new role needs at least one label **[default]**; the record is
  `{ "<role>": ["<permission>", ...] }` under `system_state` key `builtin_roles` **[default]**; an
  owner-made role that shares the name of a new built-in role is left alone and counted as delivered
  **[default]**; delete button "Delete role", red **[default]**; endpoint
  `POST /api/roles/{name}/restore` **[default]**.
- The migration number below is `0023`. The kiosk plan also wants `0023`. Whichever lands second takes the
  next free number and renames its file and import.

## Kiosk plan hand-over

The kiosk plan (Task 2) adds a built-in `kiosk` role and the permission `kiosks.manage`. After this plan it
does that without touching the `roles` table.

**Interfaces (for the kiosk plan's Task 2 and Task 3):**
- Consumes (from this plan's Task 1): `BUILTIN_ROLES` in `packages/core/src/builtin-roles.ts`. Add one entry:
  `{ name: 'kiosk', isAdmin: false, labels: { en: 'Kiosk', uk: 'Кіоск' }, permissions: ['printers.view', 'printers.operate', 'notifications.view'] }`.
  The labels test in Task 1 then fails until every language is filled.
- The kiosk migration creates tables only. It must not insert the `kiosk` role and must not add
  `kiosks.manage` to `admin`. The next start delivers the role through Task 4 (created once, and never again
  after the owner deletes it); `admin` holds `kiosks.manage` because it holds everything.
- Add `'kiosks.manage'` to `PERMISSIONS` (api) and the web matrix list as the kiosk plan already says.
- The kiosk migration test "role `kiosk` is builtin with exactly the three permissions" becomes a test on
  `accounts.deliverBuiltinRoles(BUILTIN_ROLES)`: after it, `kiosk` exists with the three permissions, and a
  second call changes nothing.
- Produces for this plan: `KioskRepository.countByRole(): Promise<Map<string, number>>` (kiosks per role
  name). The kiosk plan's Task 5 passes it to the roles routes as `kioskCounts` (Task 5 below). Until then
  the count is 0.
- The Kiosks tab must cope with the `kiosk` role being gone: the kiosk dialog then has no role pre-ticked.
- If the kiosk migration lands first and has already inserted `kiosk` and given `kiosks.manage` to `admin`,
  nothing breaks: delivery sees an existing role with the same name, leaves it alone and records it.

## Review Focus

1. **An upgrade must not lock out the owner.** An install that went through the old migrations keeps a
   working `admin` after Task 3: `getUser` returns every known permission, including `clearing.hold` and
   `notifications.manage`, and the account of the only admin still passes the last-admin rule. Test in
   Task 3.
2. **Two starts at once must not create a role twice or crash.** Test in Task 4: two concurrent
   `deliverBuiltinRoles` calls on an empty record leave one `kiosk` role and one record.
3. **A user whose only role was deleted can still sign in and sees nothing.** Test in Task 5: delete
   `viewer` while Mina holds only it; Mina's `GET /api/auth/me` answers 200 with no permissions, and her
   API token reads nothing.
4. **Labels must stay in the supported languages and bounded.** Test in Task 5: `PUT` with a `ru` label key,
   a 200-character label, or a whitespace-only label as the only label of a new role answers 400.
5. **Restore must not hand roles back to people, and `admin` must refuse every edit that weakens it.**
   Test in Task 4: after restoring `viewer`, Mina still has no role. Test in Task 3 and 5: `PUT
   /api/roles/admin` with a `permissions` field answers 400 `admin_role_protected`.

---

### Task 1: Built-in roles constant and label helpers (core)

**Delegate:** sonnet. Ordinary logic with the fallback order spelled out; a wrong label never locks anyone out.

**Files:**
- Create: `packages/core/src/builtin-roles.ts`, `packages/core/src/builtin-roles.test.ts`
- Modify: `packages/core/src/index.ts` (export)

**Interfaces:**
- Produces:
  - `type Labels = Partial<Record<Language, string>>`
  - `interface BuiltinRole { name: string; isAdmin: boolean; labels: Record<Language, string>; permissions: readonly string[] }`
  - `const BUILTIN_ROLES: readonly BuiltinRole[]`: `admin` (`isAdmin: true`, `permissions: []`, the code ignores
    it for admin **[default]**), `operator` (`notifications.view`, `printers.operate`, `printers.view`,
    `tokens.own`), `viewer` (`notifications.view`, `printers.view`). Labels: Admin/Адміністратор,
    Operator/Оператор, Viewer/Глядач.
  - `isBuiltinRole(name: string): boolean`; `builtinRole(name: string): BuiltinRole | undefined`
  - `const ROLE_NAME_PATTERN = /^[a-z][a-z0-9_]{0,31}$/`; `isRoleName(value: string): boolean`
  - `pickText(texts: Labels | undefined, viewer: Language, farm: Language): string | null`: the text in the
    viewer's language, then the farm's, else null. Empty strings count as missing.
  - `roleLabel(role: { name: string; labels: Labels }, viewer: Language, farm: Language): string`: for each of
    viewer then farm language, the stored label, then (for a built-in role) the constant's label for that
    language; else the machine name.

- [ ] **Step 1: Write the failing tests** in `builtin-roles.test.ts`:
  - `every built-in role has a label in every supported language` (for each `BUILTIN_ROLES` entry and each
    `LANGUAGES` value, a non-empty string).
  - `only admin is the admin role` (exactly one `isAdmin`, named `admin`).
  - `role names follow the machine name format`: `isRoleName('camera_watchers')` true; `'Camera'`, `'1cam'`,
    `'cam-watchers'`, `''`, a 33-character name false; a 32-character name true.
  - `label order`: `roleLabel({ name: 'operator', labels: { uk: 'Старший' } }, 'uk', 'en')` is `Старший`;
    with `labels: {}` and viewer `uk` it is `Оператор` (constant); a custom role
    `{ name: 'camera_watchers', labels: { en: 'Camera watchers' } }` with viewer `uk`, farm `en` is
    `Camera watchers`; with `labels: {}` it is `camera_watchers`; the viewer's language comes first, so
    `operator` with only a stored `en` label and viewer `uk` gives the constant's `Оператор`, not the stored
    English one.
- [ ] **Step 2: Run** `pnpm vitest run packages/core/src/builtin-roles.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the file with the signatures above; JSDoc cites spec sections 1 and 2 of the
  built-in roles design. Export from `index.ts`.
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(core): built-in roles as a constant with labels`.

### Task 2: The delivery plan (core, pure)

**Delegate:** strong. This decides which permissions appear and which never come back; a mistake either
re-adds what the owner removed or leaves a role without what an upgrade promised.

**Files:**
- Create: `packages/core/src/builtin-delivery.ts`, `packages/core/src/builtin-delivery.test.ts`
- Modify: `packages/core/src/index.ts`

**Interfaces:**
- Consumes: `BuiltinRole` (Task 1).
- Produces:
  - `type DeliveryRecord = Record<string, readonly string[]>`
  - `interface DeliveryPlan { create: BuiltinRole[]; add: { name: string; permissions: string[] }[]; record: DeliveryRecord }`
  - `planDelivery(defs: readonly BuiltinRole[], record: DeliveryRecord | null, existing: ReadonlySet<string>): DeliveryPlan`

Rules (spec section 5), per definition `def`:
- `def.name` not in the record: new role. If it is not in `existing`, it goes to `create`; if it exists it is
  left alone. Either way `record[def.name] = def.permissions`.
- `def.name` in the record: for each default permission missing from `record[def.name]`: if the role is in
  `existing`, it goes to `add`; either way it joins the record. Permissions in the record that the
  definition no longer lists stay in the record. A record entry of a role no longer in `defs` is kept.
- `null` record behaves as `{}`. Nothing is ever removed from a role. The result is a new object; inputs are
  not changed.

- [ ] **Step 1: Write the failing tests** (names and assertions):
  - `the example from the spec`: defs `admin` (isAdmin), `operator` (`printers.view`, `printers.operate`,
    `printers.clear`), `viewer` (`printers.view`, `printers.clear`), `kiosk` (`printers.view`); record
    `{ admin: [], operator: ['printers.view', 'printers.operate'], viewer: ['printers.view'] }`; existing
    `{ admin, operator }` (viewer deleted). Expect `create` = `[kiosk]`; `add` =
    `[{ name: 'operator', permissions: ['printers.clear'] }]` and nothing for `viewer`; the record gains
    `printers.clear` for both and a `kiosk` entry.
  - `a permission the owner removed is not added again` (record lists `printers.operate`, existing role
    lacks it; no `add`).
  - `a deleted role is not created again` (in the record, not in existing; `create` empty).
  - `a role the owner made with the name of a new built-in role is left alone` (not in the record, in
    existing; `create` and `add` empty, record has the entry).
  - `running it again on its own result changes nothing` (feed `plan.record` back; `create` and `add` empty,
    record equal).
  - `a null record treats every role as new`.
  - `the inputs are not changed` (freeze the inputs).
- [ ] **Step 2: Run** `pnpm vitest run packages/core/src/builtin-delivery.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `planDelivery`.
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(core): plan what an upgrade adds to built-in roles`.

### Task 3: Roles table, admin by flag, account rules (db)

**Delegate:** strong. A migration that changes existing data, and the rules that keep the owner from being
locked out of user and role management.

**Files:**
- Create: `packages/db/src/migrations/0026-builtin-roles.ts`
- Modify: `packages/db/src/migrations.ts`, `packages/db/src/database.ts` (`RolesTable`: remove `builtin`, add
  `labels`, `is_admin`), `packages/db/src/accounts.ts`, `packages/db/src/accounts.test.ts`
- Modify (compile fixes only): `packages/api/src/main.ts`, `packages/api/src/test-app.ts` (second argument of
  `AccountRepository`), `packages/api/src/schemas.ts` (`Role` gains `labels`, `isAdmin`; `builtin` is computed
  with `isBuiltinRole`), `packages/api/src/routes/roles.ts` (map the new record), the db tests that call
  `new AccountRepository(db)` (listed by `grep -rn "new AccountRepository" packages`)
- Regenerate: `docs/schema.md`, sdk

**Interfaces:**
- Consumes: `Labels`, `isRoleName`, `ROLE_NAME_PATTERN` (Task 1).
- Produces:
  - Migration: `roles.labels jsonb not null default '{}'`, `roles.is_admin boolean not null default false`
    (true for `admin`), drops `roles.builtin`. Fills `system_state` key `builtin_roles` (`on conflict do
    nothing`) from a literal snapshot of this version's defaults, for the built-in roles that exist:
    `admin: [channels.link, clearing.hold, notifications.manage, notifications.view, printers.manage,
    printers.operate, printers.view, roles.manage, settings.manage, tokens.own, users.manage]`,
    `operator: [notifications.view, printers.operate, printers.view, tokens.own]`,
    `viewer: [notifications.view, printers.view]`. The snapshot is a copy in the migration file, never an
    import of the live constant. `down` restores `builtin` (true for these three names), drops the new
    columns and the record. `describeTable` for `roles` with all four columns (`name` is "Machine name,
    never changes").
  - `new AccountRepository(db: Kysely<Database>, knownPermissions: () => readonly string[])`. The api passes
    `() => PERMISSIONS`.
  - `interface RoleRecord { name: string; permissions: string[]; labels: Labels; isAdmin: boolean; userCount: number }`
    (`userCount` counts every holder, kiosk accounts included; the route corrects it in Task 5).
  - `AccountRuleCode = 'last_admin' | 'admin_role_protected' | 'invalid_role' | 'role_not_found'`.
  - `listRoles(): Promise<RoleRecord[]>`; for an `isAdmin` role `permissions` is `knownPermissions()` sorted.
  - `upsertRole(name: string, change: { labels?: Labels; permissions?: string[] }): Promise<RoleRecord>`:
    - `change.permissions` present for an `isAdmin` role: `admin_role_protected`, even when equal.
    - The role does not exist (a create): `name` must pass `isRoleName`, and `labels` must have at least one
      non-empty value after trimming, else `invalid_role`; `permissions` defaults to `[]`.
    - `labels`, when present, replaces the stored map; values are trimmed and empty ones dropped. Omitted
      fields are kept.
  - `deleteRole(name)`: an `isAdmin` role throws `admin_role_protected`; any other role is deleted (its
    `user_roles` go with it by cascade); an unknown name does nothing.
  - One private helper `permissionsOf(roles)` used by `getUser`, `listUsers` and the session lookup, so a
    user holding an `isAdmin` role gets `knownPermissions()` and nobody else's list changes.
  - `assertNotLastAdmin` counts holders of roles with `is_admin` instead of the name `admin`; export it for
    the user blocking that comes with {12.4w}.

- [ ] **Step 1: Write the failing tests** in `accounts.test.ts` (with the helper `channels.test.ts:114`
  uses to build a database at an older migration for the migration cases):
  - `migrating an old database keeps admin working` (Review Focus 1): at version 22 an admin user and an
    operator who lost `printers.operate`; after `up`, `admin` has `is_admin`, the user's permissions equal
    `PERMISSIONS`, the operator's list is unchanged, `builtin` is gone, the record lists the three roles.
  - `migrating twice down and up gives the same record`.
  - `admin holds every known permission, including ones added later` (construct with a list that has an
    extra `cats.pet`).
  - `admin cannot be deleted` and `admin cannot have its permissions edited` (`admin_role_protected`;
    editing its labels works; clearing a label removes the key).
  - `operator can be deleted and its holders are left without roles`.
  - `a new role needs a valid machine name and a label` (`Camera`, `cam-watchers`, a 33-character name,
    and no labels each give `invalid_role`; `camera_watchers` with `{ en: 'Camera watchers' }` works).
  - `an old role keeps its odd name` (a role `night-shift` inserted by SQL can be edited and listed).
  - `the last admin keeps the role` (the existing last-admin cases, now through `is_admin`).
- [ ] **Step 2: Run** `pnpm vitest run packages/db/src/accounts.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the migration (register it in `migrations.ts`), table types, repository changes
  and the compile fixes listed under Files.
- [ ] **Step 4: Run** the db tests, `pnpm typecheck`, `pnpm docs:schema`, `pnpm api:generate`. Expected:
  PASS; `docs/schema.md` and sdk change. Fix the API and web tests that referenced `builtin` or the two
  removed codes only as far as needed to compile; Tasks 5 and 8 finish them.
- [ ] **Step 5: Commit** `feat(db): roles with labels and an admin flag`.

### Task 4: Deliver and restore built-in roles (db and server start)

**Delegate:** strong. This is the code that creates roles on every start; a bug here can re-add removed
permissions or leave a fresh install without `admin`.

**Files:**
- Modify: `packages/db/src/accounts.ts`, `packages/db/src/accounts.test.ts` (or a new
  `packages/db/src/builtin-roles.test.ts`), `packages/api/src/main.ts`, `packages/api/src/test-app.ts`

**Interfaces:**
- Consumes: `BUILTIN_ROLES`, `BuiltinRole` (Task 1), `planDelivery`, `DeliveryRecord` (Task 2), the roles
  table (Task 3).
- Produces on `AccountRepository`:
  - `deliverBuiltinRoles(defs: readonly BuiltinRole[]): Promise<void>`: one transaction that takes
    `pg_advisory_xact_lock(hashtext('builtin_roles'))`, reads the record (missing means `null`) and the
    existing role names, calls `planDelivery`, inserts `create` (stored `labels` `{}`, `is_admin` from the
    definition, permissions from the definition), appends `add` with `array_cat` on a de-duplicated list,
    and writes the record.
  - `restoreBuiltinRole(def: BuiltinRole): Promise<RoleRecord>`: an `isAdmin` definition throws
    `admin_role_protected`. A missing role is created from the definition; an existing one gets the
    definition's permissions and `labels = {}`. In both cases `record[def.name] = def.permissions`. Users are
    not given the role.
- `main.ts` and `test-app.ts` call `await accounts.deliverBuiltinRoles(BUILTIN_ROLES)` after migrations and
  before the bootstrap admin is created. The bootstrap needs the `admin` role to exist.

- [ ] **Step 1: Write the failing tests:**
  - `the upgrade example from the spec` against the database: owner removed `printers.operate` from
    `operator`, deleted `viewer`, and changed `admin`'s labels; deliver defs with `printers.clear` added to
    `operator` and `viewer` plus a new `kiosk`. Expect `operator` has `printers.clear` and lacks
    `printers.operate`, `viewer` is absent, `kiosk` exists once, `admin`'s labels are untouched.
  - `a second delivery changes nothing` (roles and record equal before and after).
  - `a name collision is left alone` (an owner-made `kiosk` with its own permissions keeps them; the record
    lists it).
  - `two deliveries at once create the role once` (Review Focus 2: `Promise.all` of two calls).
  - `a fresh database ends with admin, operator, viewer and a full record`.
  - `restoring a deleted role creates it with the defaults and nobody holds it` (Review Focus 5).
  - `restore defaults replaces permissions and clears labels` (a custom permission and a label on
    `operator` are gone afterwards; the record holds the defaults).
  - `restoring admin is refused` (`admin_role_protected`).
  - `a role created by hand with the name of a deleted built-in role counts as that built-in role`: after
    `upsertRole('viewer', { labels: { en: 'Watcher' } })`, a delivery that adds a permission to `viewer`
    adds it to the new role (the record still lists `viewer`).
- [ ] **Step 2: Run** `pnpm vitest run packages/db/src/accounts.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the two methods and the two calls.
- [ ] **Step 4: Run** the db tests and `pnpm vitest run --project @plastic-barrel/api`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(db): deliver built-in roles on every start`.

### Task 5a: Routes that accept any of several permissions (api)

**Delegate:** strong. This changes the one place that decides who may call a route; a slip grants access
or locks people out. The kiosk plan's Task 4 edits the same file, so keep the change small.

**Files:**
- Modify: `packages/api/src/auth/plugin.ts` (`RouteAccess`, the `onRequest` check, the `routeTable` entry)
- Test: `packages/api/src/routes/routes.test.ts`, `packages/api/src/auth/plugin.test.ts` (create if missing)

**Interfaces:**
- Produces: `RouteAccess = Permission | readonly Permission[] | 'authenticated' | null`. An array means "any
  one of these": the request passes when the principal holds at least one. An empty array is a startup
  error. `app.routeTable` keeps the array as given. The 403 body names the options: `Missing permission
  users.manage or roles.manage`.

- [ ] **Step 1: Write the failing tests:** `a route with two permissions admits a holder of either` (the
  test app registers `GET /test/either` with `['users.manage', 'roles.manage']`; a user with only the first
  gets 200, only the second 200, neither 403 `missing_permission` naming both); `an API token narrowed to
  neither is refused`; `an empty list fails at startup`; `routes with a single permission behave as before`
  (the existing route-table audit in `routes.test.ts` still passes).
- [ ] **Step 2: Run** `pnpm vitest run packages/api/src/auth packages/api/src/routes/routes.test.ts`.
  Expected: FAIL.
- [ ] **Step 3: Implement** the type and the check; wrap a single permission as before.
- [ ] **Step 4: Run** the API suite. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): let a route accept any of several permissions`.

### Task 5: Roles API

**Delegate:** sonnet. Thin routes over the rules Tasks 3, 4 and 5a already enforce; the tests check the
lock-out cases end to end.

**Files:**
- Modify: `packages/api/src/routes/roles.ts`, `packages/api/src/schemas.ts`, `packages/api/src/errors.ts`,
  `packages/api/src/errors.test.ts`, `packages/api/src/app.ts` (pass `kioskCounts`),
  `docs/api/errors.md`
- Test: `packages/api/src/routes/roles.test.ts` (create), `packages/api/src/routes/admin-lockout.test.ts`
- Regenerate: sdk

**Interfaces:**
- Consumes: `AccountRepository` methods (Tasks 3, 4), the any-of route access (Task 5a), `BUILTIN_ROLES`, `builtinRole`, `isBuiltinRole`,
  `LANGUAGES`.
- Produces:
  - `Role = { name, labels, permissions, isAdmin, builtin, userCount, kioskCount }`. `labels` holds the
    stored labels only; the web falls back to the constant.
  - `roleRoutes(app, deps: { accounts; accountChanges; kioskCounts?: () => Promise<ReadonlyMap<string, number>> })`.
    `kioskCount` is `kioskCounts()` for the role or 0; `userCount` is the holder count minus `kioskCount`,
    never below 0.
  - `GET /api/roles` with `permission: ['roles.manage', 'users.manage']` (Task 5a) → `Role[]`. The user form
    needs the list, and the two permissions are equally strong (`docs/api/permissions.md`, Restricted), so
    reading roles is not split between them **[default]**. Changing roles stays `roles.manage` only.
  - `PUT /api/roles/:name` (`roles.manage`) with `{ labels?: Labels, permissions?: PermissionName[] }`. The
    labels schema allows only `LANGUAGES` keys (`additionalProperties: false`), 80 characters at most
    **[default]**. Creates or updates → `Role`.
  - `DELETE /api/roles/:name` → 204.
  - `POST /api/roles/:name/restore` (`roles.manage`) → `Role`; 404 `role_not_found` when the name is not in
    `BUILTIN_ROLES`; 400 `admin_role_protected` for `admin`.
  - Error codes: add `admin_role_protected`, `invalid_role`, `role_not_found`; remove
    `admin_role_permissions` and `builtin_role`. `AccountRuleError` codes map to 400, except `role_not_found`
    to 404.
- The kiosk plan's Task 5 passes `kioskCounts: () => kiosks.countByRole()`.

- [ ] **Step 1: Write the failing tests:**
  - `lists roles with labels, counts and the built-in flag` (`operator` is `builtin: true`, `camera_watchers`
    is not; `admin.permissions` equals `PERMISSIONS`; `userCount` counts Mina and Socks).
  - `userCount leaves out kiosk accounts` (inject `kioskCounts` returning `operator → 1`).
  - `creates a role with a label, rejects a bad name and no label` (400 `invalid_role`).
  - `rejects a ru label key, a 200-character label, and a whitespace-only first label` (Review Focus 4).
  - `deletes operator` (204, gone from the list); `deleting admin is refused` (400 `admin_role_protected`).
  - `PUT admin with permissions is refused, with labels works` (Review Focus 5).
  - `restore recreates viewer with defaults` and `restore on a custom role is 404 role_not_found`.
  - `a user left without roles still signs in and sees nothing` (Review Focus 3).
  - `GET /api/roles works with users.manage alone and is 403 without either permission`.
  - In `errors.test.ts`: the exact code list matches the new one. In `admin-lockout.test.ts`: replace the
    cases for the removed codes.
- [ ] **Step 2: Run** `pnpm vitest run packages/api/src/routes/roles.test.ts packages/api/src/errors.test.ts`.
  Expected: FAIL.
- [ ] **Step 3: Implement** the routes and schemas, wire `kioskCounts` as optional in `app.ts`.
- [ ] **Step 4: Run** the tests, the whole API suite, `pnpm api:generate`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): edit, delete and restore built-in roles`.

### Task 6: Permission labels in the registry

**Delegate:** haiku. A small registry with the tests written below; no access decisions.

**Files:**
- Modify: `packages/api/src/permissions.ts`; create `packages/api/src/routes/permissions.ts`; register in
  `packages/api/src/app.ts`
- Test: `packages/api/src/permissions.test.ts` (create if missing), `packages/api/src/routes/permissions.test.ts`
- Regenerate: sdk

**Interfaces:**
- Produces:
  - `type PermissionInfo = { name: string; labels: Labels; hints: Labels }`
  - `createPermissionRegistry(core: readonly string[]): { declare(info: PermissionInfo): void; list(): PermissionInfo[] }`.
    `list()` returns every core name with empty `labels` and `hints` (their texts live in the web catalogs,
    spec section 4), then declared ones, sorted by name. `declare` throws on a name already present.
  - `GET /api/permissions` (`'authenticated'`) → `PermissionInfo[]`.
  - Nothing calls `declare` yet. The path for an extension to declare permissions (spec 6.2) arrives with
    the first extension that needs it; `PermissionName` still accepts the core names only.

- [ ] **Step 1: Write the failing tests:** `lists the core permissions with no texts`; `a declared permission
  shows its labels and hints`; `declaring a core name twice throws`; `GET /api/permissions is open to any
  signed-in user and 401 without a session`.
- [ ] **Step 2: Run** the two test files. Expected: FAIL.
- [ ] **Step 3: Implement** and register one registry in `app.ts`.
- [ ] **Step 4: Run** the tests and `pnpm api:generate`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): permission labels in the registry`.

### Task 7: Machine name from a label (web, pure)

**Delegate:** haiku. One pure function with its tests written below.

**Files:**
- Create: `packages/web/src/features/access/machineName.ts`, `machineName.test.ts`

**Interfaces:**
- Produces: `machineNameFromLabel(label: string): string`: transliterates Ukrainian with the national 2010
  table, lower-cases, turns every run of other characters into one `_`, strips leading characters until a
  letter and strips trailing `_`, and cuts to 32 characters. The result passes `isRoleName` or is `''`.

- [ ] **Step 1: Write the failing tests:** `'Camera watchers'` → `camera_watchers`; `'Нічна зміна'` →
  `nichna_zmina`; `'Щітка'` → `shchitka`; `'  3D prints!  '` → `d_prints`; `'!!!'` → `''`; a 60-character
  label gives a result of at most 32 characters with no trailing `_`; every non-empty result passes
  `isRoleName`.
- [ ] **Step 2: Run** `pnpm vitest run packages/web/src/features/access/machineName.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with a lookup table for the Ukrainian letters (`ь`, `'` and `’` produce nothing).
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): propose a machine name from a role label`.

### Task 8: Labels and role lists in the web app

**Delegate:** sonnet. Ordinary hooks and a list change, on tests that check what is shown.

**Files:**
- Create: `packages/web/src/features/access/labels.ts`, `labels.test.tsx`
- Modify: `packages/web/src/features/access/queries.ts` (ordering, the roles query enabled for either permission),
  `UsersPanel.tsx` (remove `BUILTIN_ROLES`), `AccessView.tsx`, `permissions.ts` (`usePermissionLabel`;
  remove `ADMIN_KEEPS`), `Access.test.tsx`, `packages/web/src/app/api.ts` (drop the `builtin_role` and
  `admin_role_permissions` messages; add messages for `admin_role_protected`, `invalid_role`,
  `role_not_found`), the `uk` and `en` catalogs

**Interfaces:**
- Consumes: `roleLabel`, `pickText`, `BUILTIN_ROLES` (Task 1), the sdk types and `GET /api/roles`
  (Tasks 5, 6).
- Produces:
  - `useRoleLabel(): (role: { name: string; labels: Labels }) => string`: viewer language from Lingui, farm
    language from the farm level of `GET /api/settings`.
  - `usePermissionLabel(): (name: string) => { label: string; hint: string | null }`: a Lingui message for each
    core permission (label, for example "View printers") and the existing hint; extension texts from
    `GET /api/permissions` with `pickText`; else the permission name.
  - `rolesQuery`: built-in roles first in `BUILTIN_ROLES` order, then the rest by label.
  - The user form offers the roles from `GET /api/roles` (label, machine name in mono next to it), not a fixed
    list, whether the viewer has `users.manage` or `roles.manage`. The `roleNames` prop becomes `roles: Role[]`;
    `AccessView` loads the list when the viewer holds either permission.

- [ ] **Step 1: Write the failing tests:** `an untouched operator is shown as Оператор in Ukrainian`;
  `a stored label beats the constant`; `a custom role without labels shows its machine name`;
  `the user form offers the roles from the server, including camera_watchers, and not a fixed list`;
  `built-in roles are listed first in the constant's order`; `permission labels fall back to the name`.
- [ ] **Step 2: Run** `pnpm vitest run packages/web/src/features/access`. Expected: new cases FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the access tests; `pnpm i18n:extract`, fill `uk`, `pnpm i18n:check`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): show role and permission labels`.

### Task 9: Roles page: create and edit with labels

**Delegate:** sonnet. UI logic on top of Tasks 7 and 8. Goes through `better-design` (principles before,
review rules after).

**Files:**
- Modify: `packages/web/src/features/access/RolesPanel.tsx`, `Access.test.tsx` (or
  `RolesPanel.test.tsx`), the catalogs
- Create: `packages/web/src/features/access/RoleDialog.tsx`, `RoleMenu.tsx`

**Interfaces:**
- Consumes: `machineNameFromLabel` (Task 7), `useRoleLabel`, `usePermissionLabel` (Task 8), `LANGUAGES`,
  `isRoleName` (core).
- Produces:
  - `RoleDialog({ role: Role | null, onDone })`: one text input per `LANGUAGES` value (placeholder for a
    built-in role is the constant's label). For a new role, a "Machine name" field fills itself from the
    first non-empty label while the owner types and stops following once the owner edits it by hand; it is
    editable until the first save. For an existing role the machine name is shown as read-only mono text.
    A new role needs one label; a built-in role may save with none.
  - `RoleMenu({ role, onEdit, onRestore, onDelete })` in each column header, built on React Aria's
    `MenuTrigger`/`Menu` (there is no menu in `ui/` yet): Edit labels, Restore defaults (built-in roles
    except `admin`), Delete (all roles except `admin`).
  - Column headers show the label with the machine name in small mono type.
  - The `admin` column shows one cell "Holds every permission" (rowSpan over all permission rows) instead of
    checkboxes, and the "admin keeps these" lock logic goes away.
  - Permission rows show the label with the machine name in mono (`usePermissionLabel`).
  - Saving sends `{ labels }` only; ticking a permission sends `{ permissions }` only.

- [ ] **Step 1: Write the failing tests:** `the machine name follows the label until it is edited by hand`;
  `the machine name is locked after the first save and shown as text when editing`; `a new role cannot be
  saved without a label`; `a built-in role can be saved with empty labels and returns to the default`;
  `the admin column has no checkboxes`; `ticking a permission sends only permissions`; `the header shows the
  label and the machine name`; `a taken machine name is refused before saving`.
- [ ] **Step 2: Run** `pnpm vitest run packages/web/src/features/access`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests, the whole web project, i18n extract and check. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): create and edit roles with labels in several languages`.

### Task 10: Roles page: delete dialog and restore

**Delegate:** sonnet. UI over the endpoints from Task 5; the data for the dialog comes with the role.
Same file as Task 9, so it runs after it.

**Files:**
- Modify: `packages/web/src/features/access/RolesPanel.tsx`, its tests, the catalogs
- Create: `packages/web/src/features/access/DeletedBuiltinRoles.tsx`

**Interfaces:**
- Consumes: `Role.userCount`, `Role.kioskCount`, `BUILTIN_ROLES`, `POST /api/roles/{name}/restore`.
- Produces:
  - The delete `ConfirmDialog` names the effect: "{n} users and {k} kiosks have this role." (plural forms
    through Lingui; the kiosk part is left out when `kioskCount` is 0, and the whole sentence when both are
    0). When the viewer has `users.manage`, the people whose only role this is are named from
    `GET /api/users`: "Mina will be left without a role and will see nothing until someone gives them
    another." Button "Delete role", red.
  - `DeletedBuiltinRoles({ roles })`: a block "Deleted built-in roles" listing the entries of
    `BUILTIN_ROLES` (not `admin`) that are missing from the list, each with a "Restore" button; the block is
    hidden when nothing is deleted.
  - "Restore defaults" in `RoleMenu` opens a `ConfirmDialog` ("replaces its permissions with the defaults
    and clears its labels"); both restore actions invalidate the roles, users and `me` queries.

- [ ] **Step 1: Write the failing tests:** `the delete dialog counts users and kiosks`; `it names who is
  left without a role when the viewer may see users`; `it says nothing about people for a viewer without
  users.manage`; `deleting a built-in role removes its column and lists it under Deleted built-in roles`;
  `Restore brings the role back with its default ticks and nobody holds it`; `Restore defaults asks first,
  then resets ticks and labels`; `admin has no Delete and no Restore defaults`.
- [ ] **Step 2: Run** `pnpm vitest run packages/web/src/features/access`. Expected: new cases FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests, the whole web project, i18n extract and check. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): delete built-in roles with a warning and restore them`.

### Task 11: Spec and docs

**Delegate:** sonnet. Prose for a public repository (use the `humanizer` and `avoid-ai-writing` skills) and
three small edits to other documents. Can start after Task 5.

**Files:**
- Modify: `docs/superpowers/specs/2026-10-25-farm-manager-design.md`, `docs/api/permissions.md`,
  `docs/api/errors.md` (check complete), `docs/superpowers/specs/2026-10-29-builtin-roles-design.md`,
  `docs/superpowers/plans/done/2026-10-29-kiosk-mode.md`, `README.md` or the user docs if they list roles

- [ ] **Step 1: Main spec.** Rewrite `{6.2}`: built-in roles are a constant in the code; an upgrade only
  adds; all but `admin` can be edited and deleted; `admin` holds every permission by flag. Change `{12.4p}`
  to "implemented, see 6.2". Add numbered paragraphs for labels in several languages (`{6.2a}`) and for
  delivery (`{6.2b}`) in spec style, with cat examples.
- [ ] **Step 2: Permissions doc.** Rewrite "Lock-out protection" (the `admin` role holds every permission
  and cannot be deleted or have its permissions edited; the last admin keeps the role; any other built-in
  role can be deleted and restored) with the new codes `last_admin`, `admin_role_protected`. Describe
  `GET /api/permissions` and the label fallback order. Remove `builtin_role` and `admin_role_permissions`.
- [ ] **Step 3: Kiosk plan.** Apply the "Kiosk plan hand-over" block to Task 2 and Task 3 of the kiosk plan:
  the migration no longer inserts the role or touches `admin`; `BUILTIN_ROLES` gets the `kiosk` entry;
  `KioskRepository.countByRole`; Task 5 passes `kioskCounts`.
- [ ] **Step 4: Design doc.** Mark the built-in roles design as built; list the answers in section 11 that
  this plan fixed (see "Open questions" below).
- [ ] **Step 5: Run** `pnpm check` and `node tools/private-terms/check.ts --staged` after staging. Expected:
  PASS, no private terms.
- [ ] **Step 6: Commit** `docs: built-in roles that can change in the design and API docs`.

---

## Order and parallel work

Run Task 1 first; the others lean on it. Then:

- Tasks 2 and 3 can run in parallel (different packages; Task 3 touches the API only to compile).
- Task 4 needs Tasks 2 and 3.
- Task 5 needs Tasks 4 and 5a. Tasks 5a, 6 and 7 need nothing and can start at once, even before Task 1.
- Task 8 needs Tasks 5 and 6 (sdk types). Task 9 needs Tasks 7 and 8. Task 10 needs Task 9 (same file).
- Task 11 needs Task 5 and can run next to Tasks 8 to 10.

The risky tasks (2, 3, 4, 5a) come first. Tasks 6, 7 and 11 can go to cheaper agents while they run.
Task 5a and the kiosk plan's Task 4 both edit `packages/api/src/auth/plugin.ts`; do not run them at the same
time, and rebase whichever comes second.

## Self-review

- Spec coverage: sections 1 and 2 (Tasks 1, 3, 9), 3 (Task 3), 4 (Tasks 6, 8), 5 (Tasks 2, 3, 4), 6 (Tasks 3,
  5, 10), 7 (Tasks 4, 5, 10), 8 (Tasks 3, 5), 9 (Tasks 3, 5, 6, 11), 10 (hand-over block, Tasks 8, 11).
  The tests listed at the end of spec section 10 are in Tasks 1 to 5.
- The last-admin rule is kept in Task 3 and tested; blocking users does not exist yet, so only the exported
  helper is prepared.

## Open questions

All have a **[default]** the plan already uses; the owner can change any of them before the task starts.

1. Machine names are lower-case ASCII (`^[a-z][a-z0-9_]{0,31}$`). The spec says "letters"; the form lowers
   case anyway, and the old role paths were lower-case.
2. A label is at most 80 characters, and `PUT` replaces the whole label map (a cleared input is simply
   absent).
3. The `admin` entry in the constant has an empty `permissions` list, because the flag makes the list
   irrelevant.
4. Two error codes beyond the spec's `admin_role_protected`: `invalid_role` (400, bad machine name or no
   label) and `role_not_found` (404, restore of a name that is not built-in). The spec removes
   `admin_role_permissions` and `builtin_role`; the errors doc says names never change once released, so
   this is a deliberate break.
5. `PUT /api/roles/admin` with a `permissions` field is refused even when the list is the same.
6. `GET /api/roles` can be read with `users.manage` or `roles.manage`, because the two permissions are equally
   strong; writing stays with `roles.manage`. Merging the two permissions into one is not part of this plan.
7. The migration snapshot of defaults is a literal copy of this version's lists, so later changes to the
   constant arrive through delivery.
8. `userCount` leaves out kiosk accounts; `kioskCount` comes from an injected function that returns nothing
   until the kiosk plan wires it.
9. The delete dialog names people left without a role only when the viewer has `users.manage`.
10. In the permission matrix the `admin` column is one "Holds every permission" cell.
11. Core permission labels live in the web catalogs; `GET /api/permissions` carries texts only for declared
    (extension) permissions, and nothing declares one yet.
