# Kiosk mode Implementation Plan

Status: built in four pull requests (#261, #264, #267 and the one after them), see spec 4.16. Read "Departures from the plan" first: the plan was
written on 2026-10-29 and the code moved on before it was built.

## Departures from the plan (2026-11-14)

The plan was checked against `main` at #251 before work started. Where a task below disagrees with this
list, this list wins.

**Delivery.** Four pull requests, each opened after the one before is in `main`:

1. Kiosk accounts and sessions: Tasks 1 to 4.
2. Managing and connecting kiosks, what a kiosk shows: Tasks 5 to 7.
3. Sign-in by QR code or typed code and the Kiosks tab: Tasks 9 and 13.
4. The kiosk screens: Tasks 10 to 12, and the docs of Task 14.

Each pull request updates the docs its own change touches (errors, permissions, schema); Task 14 keeps
the spec sections. Sessions run the tests of the packages they touch; the full `pnpm check` runs once
before the merge.

**Task 1, settings.**
- `animations` landed with the animated logo in #40; this task adds the kiosk settings only.
- `kioskSize` is the string choice `'100' | '125' | '150'`, since a `choice` setting holds strings.
- `kiosk` is a new `SettingScope` and a level of `resolveSetting`, the most specific one, so the
  settings pages can show "Farm · Kiosk". `language`, `timeZone` and `animations` take the `kiosk`
  scope as well. A kiosk keeps its own values in `user_settings` like a person; the own layer of
  `effectiveSettings` holds a key whose scopes name `user` or `kiosk`. The routes that write it keep a
  person from holding kiosk settings and a kiosk from holding a person's.

**Task 2, schema and permissions.**
- The migration is `0102-kiosks.ts`, not `0027`.
- Built-in role delivery (`deliverBuiltinRoles`, #50 and #52) exists. The `kiosk` role is one more entry
  in `BUILTIN_ROLES`; nothing else changes there.
- The core now has 39 permissions, with the view permissions of #192 (`catalog.view`, `orders.view`,
  `presence.view` and others) and `INCLUDED_VIEWS`. `PERMISSION_KIOSK` covers all of them; a kiosk may
  still hold only `printers.view`, `printers.operate` and `notifications.view`.

**Task 4, kiosk principals.**
- `printers.operate` now opens far more than in October: emergency stop, Klipper restart, heaters off,
  the next plate, start confirmations, spool changes, presence and schedules. The route allowlist is
  what keeps a kiosk to the actions at the printer, so it is built from what the kiosk screens call
  today, not from the October list.
- There is no `GET /api/printers/:id/events`. "Recent events" on the printer page reads
  `GET /api/notifications?printerId=…`, which a kiosk may call.
- The plan renewed the session row but not the cookie, whose `expires` is fixed at sign-in. A kiosk
  session sends the cookie again whenever it moves the expiry, so the browser keeps it as long as the
  server does.

**Task 5, managing kiosks.** The user routes answer 404 for a kiosk, so nobody can give one a
password through them, and a kiosk session that is not a screen's gives nothing. A new pairing from one
address is limited to 30 a minute, since the route is public and writes a row.

**Task 3 and 6.** The repository's pairing methods came with Task 6, which uses them.

**Task 6, signing a screen in.** The wrong-code limit reuses `SignInThrottle` (`auth/sign-in-throttle.ts`)
with its own limits (5 wrong codes from one address in a minute, then a minute's lock) instead of a new
`RateLimit` class.

**Task 7, what a kiosk shows.** Places belong to locations now (`/api/locations`). "Shows" offers
whole locations as well as places and single printers. The event stream sends many more printer
messages than in October (scheduler decisions, temperatures, filament, files); every message about one
printer goes through `showsPrinter`.

**Task 8** landed in #40 and #41.

**Tasks 9 to 13, web.**
- `Root` loads `Shell` on demand (#227) and `pnpm size:web` checks page sizes against
  `packages/web/bundle-budget.json`. `KioskShell` loads on demand too and gets its own budget entry; the
  connect screen sits in the sign-in chunk and must stay small.
- The farm page is `features/farm/FarmOverview.tsx`. `Places` takes `onStyleChange` as required and
  always draws `StyleMenu`; the kiosk makes it optional. `PrinterTile` draws only the `cards` style.
- The printer page has tabs (Overview, Print, History, Files, System) in
  `features/printer/PrinterDetail.tsx`. The kiosk printer page is a page of its own that reuses the
  panels in `features/printer/panels.tsx`, `Cameras` and `ModeSwitch`.
- Farm settings has nine tabs and is shown only with `settings.manage`; the nav item comes from
  `app/navItems.tsx`. The Kiosks tab follows the left section list (`ui/SectionList.tsx`) where a tab
  has several sections.
- The clear button now offers ways to clear (all good, some rejected, all rejected, repeat). A kiosk
  holds no `prints.reject`, so it gets "Some rejected" without numbers, as any such person does.

**Tasks 9 and 13, as built.**
- Until Task 10, a signed-in kiosk gets a frame of its own (`features/kiosk/KioskShell.tsx`) that only
  names the kiosk and the screen; the app's frame would open pages a kiosk is refused.
- The connect screen and the kiosk frame load in one chunk only kiosks download
  (`features/kiosk/screens.ts`); the Kiosks tab loads when opened.
- `GET /api/roles` is readable with `kiosks.manage`, since the kiosk dialog offers roles.
- The kiosk dialog sets a kiosk's own language and animations but not its time zone; the farm's applies.
- A screen is renamed through a small dialog from its row.

**Tasks 10 to 12, as built.**
- The kiosk frame picks its page by the address itself (`features/kiosk/KioskShell.tsx`) instead of
  kiosk variants inside `FarmPage` and `PrinterPage`, so the app's pages and their budgets stay as they
  are; the kiosk's pages load in its own chunk.
- The overview reuses `NeedsYou` as it is, so a check row says "Mark as checked", not "Checked", and the
  rows keep the app's sizes, scaled by the kiosk size. Its next visit is a short block of its own; the
  app's `NextVisit` keeps "I'm going" and the reminders.
- The printer page also has the emergency stop and the spool card, which the owner gave kiosks on
  14 Nov 2026.
- Kiosks read `GET /api/print-runs`, `GET /api/scheduler/decision-log`, `GET /api/named-colours` and
  `GET /api/printers/:id/lights`, which the clear and start confirmation rows and the camera need; a kiosk
  that shows part of the farm reads them for its own printers only.
- The rule that drops a card's photo below 13rem is left out; the cards keep their photo.
- A display board puts the overview and the places side by side only from 100rem (1600 px) of real
  width; narrower, one above the other.

**Left out.** The walk-through on a kiosk (kiosk design, section 12, with `kioskWalkTimers`) is not in
the tasks below and stays for later.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Shared screens at the farm: a kiosk user with capped permissions, signed in by QR code or a typed
code, shown as a touch screen (overview, printers, notifications) or a display board, managed on a new
"Kiosks" farm settings tab; plus the animated logo and its "Animations" setting for everyone.

**Architecture:** A kiosk is a user with a row in a new `kiosks` table. The auth plugin turns a kiosk
session into a principal whose permissions are capped to the kiosk-safe set, whose routes are limited to
an allowlist, and whose printers are narrowed by the kiosk's "Shows" setting. Kiosk sessions renew on
every request. The web app keeps one router: `Root` picks `KioskShell` instead of `Shell` when `Me.kiosk`
is set, and the farm, printer and notifications pages render kiosk variants inside it.

**Tech Stack:** TypeScript, Fastify + TypeBox, Kysely on PostgreSQL, React 19 with TanStack Router and
Query, React Aria Components, Lingui, Vitest. QR codes with `uqr` (already a web dependency).

**Spec:** `docs/superpowers/specs/2026-10-29-kiosk-mode-design.md` (becomes section 4.16 of the main
design in Task 14) and `docs/superpowers/specs/2026-10-25-farm-manager-design.md` (4.1.9, 4.1.10, 4.9.1,
6, 9.4a). Mockups: `docs/design/kiosk/*.png`; the logo animation: `docs/design/kiosk/logo-animation.html`.

## Global Constraints

- Domain code never reads the system time; take a `Clock` (`tools/biome/no-direct-time.grit`).
- Every new table and column gets `describeTable` in its migration; run `pnpm docs:schema` and commit
  `docs/schema.md`.
- After any API schema change run `pnpm api:generate` and commit `packages/sdk/openapi.json` and the
  generated types.
- Every UI string goes through Lingui; `pnpm i18n:extract`, fill every `uk` message (formal «ви»), and
  `pnpm i18n:check` passes. No `ru` anything.
- Examples, fixtures and seed data use cats and cat toys only ("Farm screen", "By the rack", printers
  Luna, Whiskers, Oreo…). Never mention the owner's hardware: "a small touch screen at the farm".
- UI work goes through the `better-design` skill (principles before, review rules after), on our own
  tokens in `packages/web/src/styles/tokens.css`. Touch targets on kiosk screens: at least 44 px at 100 %.
- Kiosk-safe permissions: exactly `printers.view`, `printers.operate`, `notifications.view`; a display
  board: `printers.view` only.
- A kiosk can never hold an `is_admin` role (owner ruling, 2026-10-30; built-in roles design, section 3).
  The kiosk dialog does not offer such roles, and the server answers 400 `admin_role_protected` when a
  kiosk is created with one or its roles are changed to include one. Every other role is cut to the
  kiosk-safe set.
- Values from the kiosk design: pairing code lifetime 10 min; QR code 10 characters; typed code 8 digits;
  5 wrong codes per minute per address, then 429; claim polling every 2 s; last seen written at most
  once a minute; "online now" within 2 min; session length 1-365 days, default 14.
- Setting defaults: `kioskSessionDays` 14, `kioskSize` 100, `kioskDisplayStyle` cards,
  `kioskDisplayPlaces` all, `kioskBackToOverviewMin` 2 (0-60), `kioskScreenSaverMin` 5 (0-120),
  `kioskKeepAwake` on, `animations` on.
- Commits: Conventional Commits, one logical change each, ending with
  `Co-Authored-By: Claude <noreply@anthropic.com>`. `pnpm check` before each commit; `pnpm db:up` for
  database tests.

## Review Focus

1. **A revoked or expired kiosk screen must land on the connect screen, never on the password sign-in
   page.** Test in Task 9: with the kiosk flag in local storage and `/api/auth/me` answering 401, `Root`
   renders the connect screen.
2. **A kiosk must not reach any route outside its allowlist, even with a role that holds more than a
   kiosk may.** Test in Task 4: a kiosk whose role holds `users.manage` and `settings.manage` as well gets
   403 `kiosk_forbidden` from `PUT /api/settings/mine`, `POST /api/tokens` and `GET /api/users`, and its
   `Me.permissions` lists only the three kiosk-safe ones.
3. **A kiosk must never hold the `admin` role.** Test in Task 5: creating a kiosk with `admin`, or
   changing a kiosk's roles to include it, answers 400 `admin_role_protected` and changes nothing; test in
   Task 13: the kiosk dialog lists no `is_admin` role.
4. **A photographed QR code must not give a session.** Test in Task 6: approving a pairing and then
   claiming with a wrong secret answers 404 and sets no cookie; claiming with the right secret works once.
5. **The first touch on the screen saver must not press what is under it.** Test in Task 10: with the
   saver up, a click on the overlay hides it and the `Cleared` button's handler is not called.
6. **A kiosk that shows only some places must not see other printers through any door:** list, single
   printer, visit plan, event stream. Test in Task 7 for each.

---

### Task 1: Settings: kiosk scope, kiosk settings, `animations`

**Files:**
- Modify: `packages/core/src/settings.ts` (`Settings`, `SettingScope`, `UserSettingKey`, `SETTINGS`, `readSettings`, `effectiveSettings`)
- Modify: `packages/core/src/settings.test.ts`
- Modify: `packages/api/src/routes/settings.ts` (`USER_FIELDS`, `FARM_FIELDS`, `AllSettings`, `AllChanges`, `PERSONAL`, `problem`)
- Modify: `packages/api/src/routes/settings.test.ts`, `packages/api/src/errors.ts`, `docs/api/errors.md`
- Regenerate: `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts`

**Interfaces:**
- Produces: `SettingScope` gains `'kiosk'`; `const KIOSK = ['farm', 'kiosk'] as const`; `type KioskSettingKey = 'kioskSessionDays' | 'kioskSize' | 'kioskDisplayStyle' | 'kioskDisplayPlaces' | 'kioskBackToOverviewMin' | 'kioskScreenSaverMin' | 'kioskKeepAwake'`; `KIOSK_SETTING_KEYS: readonly KioskSettingKey[]`; `KIOSK_SIZES = [100, 125, 150] as const`; `ON_OFF = ['on', 'off'] as const`; `animations: 'on' | 'off'` with scopes `BOTH`; `effectiveSettings(farm, user, { kiosk?: Partial<Settings> })` merging farm → kiosk overrides for kiosk keys.
- Kiosk overrides are stored in `user_settings` of the kiosk user; `readSettings(stored, 'kiosk')` returns only kiosk keys plus `language`, `timeZone`, `animations`.

- [ ] **Step 1: Write the failing tests** in `packages/core/src/settings.test.ts`:
  - `kiosk settings have the defaults from the kiosk design`: `DEFAULT_SETTINGS` has `kioskSessionDays: 14`, `kioskSize: 100`, `kioskDisplayStyle: 'cards'`, `kioskDisplayPlaces: 'all'`, `kioskBackToOverviewMin: 2`, `kioskScreenSaverMin: 5`, `kioskKeepAwake: 'on'`, `animations: 'on'`.
  - `kiosk settings are kept at the farm and kiosk levels only`: `SETTINGS.kioskSize.scopes` equals `['farm', 'kiosk']`; `isValidSetting('kioskSessionDays', 0)` and `366` are false, `1` and `365` true; `isValidSetting('kioskSize', 110)` false; `kioskBackToOverviewMin` accepts 0 and 60, rejects 61; `kioskScreenSaverMin` accepts 0 and 120, rejects 121.
  - `readSettings(stored, 'user') drops kiosk keys` and `readSettings(stored, 'kiosk') keeps kiosk keys, language, timeZone and animations`.
  - `effectiveSettings uses the kiosk override over the farm value`: farm `kioskSize: 125`, kiosk `kioskSize: 150` → 150; no kiosk override → 125.
  - Update the exact `USER_SETTING_KEYS` list (adds `animations` only).
- [ ] **Step 2: Run** `pnpm vitest run packages/core/src/settings.test.ts`. Expected: FAIL on the new cases.
- [ ] **Step 3: Implement** in `packages/core/src/settings.ts`: the constants and keys above, `SETTINGS` entries (integer ranges as in the test; `kioskDisplayStyle` choice of `DISPLAY_STYLES`; `kioskDisplayPlaces` choice of `PLACES_OPEN`; `kioskSize` choice of `KIOSK_SIZES`; `kioskKeepAwake` and `animations` choice of `ON_OFF`), and the `kiosk` option of `effectiveSettings`. JSDoc on each field cites spec 4.16 and 11.
- [ ] **Step 4: Run** the core test. Expected: PASS.
- [ ] **Step 5: Write the failing API tests** in `packages/api/src/routes/settings.test.ts`:
  - `PUT /api/settings/mine` with `{ animations: 'off' }` → 200 and `mine.animations === 'off'`.
  - `PUT /api/settings/mine` with `{ kioskSize: 150 }` → 400 `kiosk_setting`.
  - `PUT /api/settings/farm` with `{ kioskSize: 150 }` by `settings.manage` → 200 (the farm value is also writable from the Kiosks route in Task 5).
  - `GET /api/settings` → `effective.kioskSize === 100` and `effective.animations === 'on'`.
- [ ] **Step 6: Run** `pnpm vitest run packages/api/src/routes/settings.test.ts`. Expected: FAIL.
- [ ] **Step 7: Implement** the fields with descriptions in `USER_FIELDS`/`FARM_FIELDS`, `AllSettings`, `AllChanges`; a `KIOSK_ONLY` set checked in `problem(body, 'user')` returning the new error code `kiosk_setting` (add to `ERROR_CODES` and `docs/api/errors.md`).
- [ ] **Step 8: Run** the API test, then `pnpm api:generate`. Expected: PASS; sdk files change.
- [ ] **Step 9: Commit** `feat(core): kiosk settings and the animations setting`.

### Task 2: Schema: kiosks, screens, pairings, the `kiosk` built-in role, `kiosks.manage`

**Files:**
- Create: `packages/db/src/migrations/0027-kiosks.ts` (0023-0025 are the bed level check, 0026 the built-in roles)
- Modify: `packages/db/src/migrations.ts` (import and `MIGRATIONS` entry), `packages/db/src/database.ts` (`KiosksTable`, `KioskPairingsTable`, new `SessionsTable` columns, `Database`)
- Modify: `packages/api/src/permissions.ts`, `packages/web/src/features/access/permissions.ts`, `packages/core/src/builtin-roles.ts` (the `kiosk` entry)
- Test: `packages/db/src/kiosks.test.ts` (migration part), `packages/api/src/permissions.test.ts` (create if missing)
- Regenerate: `docs/schema.md`

**Interfaces:**
- Produces tables:
  - `kiosks(user_id uuid pk → users.id on delete cascade, name text not null unique, kind text not null check in ('touch','board'), shows_places text[] null, shows_printers text[] null, created_at timestamptz)`; `null` shows means all.
  - `sessions` gains `screen_id uuid null unique`, `screen_name text null`, `connected_by text null` (username), `connected_at timestamptz null`, `last_seen_at timestamptz null`. A row with `screen_id` is a kiosk screen.
  - `kiosk_pairings(id uuid pk, kind text check in ('qr','code'), code_hash text unique not null, secret_hash text null, kiosk_id uuid null → kiosks.user_id on delete cascade, screen_name text null, approved_by text null, expires_at timestamptz not null)`.
- Consumes: `BUILTIN_ROLES` in `packages/core/src/builtin-roles.ts` and `accounts.deliverBuiltinRoles` (built-in
  roles plan). Adds one entry to the constant: `{ name: 'kiosk', isAdmin: false, labels: { en: 'Kiosk', uk: 'Кіоск' }, permissions: ['printers.view', 'printers.operate', 'notifications.view'] }`.
  The labels test in the built-in roles plan fails until every language is filled.
- The migration creates tables and columns only. It does not insert the `kiosk` role and does not add
  `kiosks.manage` to `admin`. The next start delivers the role (created once, and not again after the owner
  deletes it), and `admin` holds `kiosks.manage` because it holds every permission.
- If this migration lands before the built-in roles work and has already inserted `kiosk`, nothing breaks:
  delivery finds a role with that name, leaves it alone and records it as delivered.
- Produces in `packages/api/src/permissions.ts`: `'kiosks.manage'` in `PERMISSIONS`; `const KIOSK_PERMISSIONS: ReadonlySet<Permission>` (the three); `const BOARD_PERMISSIONS: ReadonlySet<Permission>` (`printers.view`). Each permission's kiosk flag lives in one record `PERMISSION_KIOSK: Record<Permission, boolean>` so a new permission must declare it (type error otherwise).
- Web: `kiosks.manage` in the matrix list with the hint `kiosks and their screens`.

- [ ] **Step 1: Write the failing tests:** `migrates kiosks` (createTestDatabase; the three tables/columns exist; migrating down drops them); `delivers the kiosk role` (after `accounts.deliverBuiltinRoles(BUILTIN_ROLES)`, `kiosk` exists with exactly the three permissions and a second call changes nothing; a deleted `kiosk` is not created again; `admin` holds `kiosks.manage`); `every permission declares whether a kiosk may hold it` (`Object.keys(PERMISSION_KIOSK)` equals `PERMISSIONS`; true exactly for the three).
- [ ] **Step 2: Run** `pnpm vitest run packages/db/src/kiosks.test.ts packages/api/src/permissions.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the migration (with `describeTable` for every new table and column; no change to `roles`), the table types, and the permission constants.
- [ ] **Step 4: Run** the tests, `pnpm docs:schema`, `pnpm api:generate`. Expected: PASS; `docs/schema.md` and sdk change.
- [ ] **Step 5: Commit** `feat(db): kiosks, kiosk screens and pairings`.

### Task 3: `KioskRepository`

**Files:**
- Create: `packages/db/src/kiosks.ts`; export from `packages/db/src/index.ts`
- Test: `packages/db/src/kiosks.test.ts`

**Interfaces:**
- Produces:
  - `type KioskKind = 'touch' | 'board'`; `interface KioskShows { places: string[]; printers: string[] }`
  - `interface KioskRecord { id: string; name: string; kind: KioskKind; roles: string[]; shows: KioskShows | null; screens: ScreenRecord[] }`
  - `interface ScreenRecord { id: string; name: string; connectedBy: string; connectedAt: Date; lastSeenAt: Date | null }`
  - `class KioskRepository(db)`:
    - `create(input: { name; kind; roles; shows }, now): Promise<KioskRecord>` (creates the `users` row with username `kiosk-<8 hex>` and an unusable password hash `!`, the `kiosks` row and roles)
    - `list(): Promise<KioskRecord[]>`, `get(id): Promise<KioskRecord | null>`, `findByUser(userId): Promise<{ kind; shows } | null>`
    - `countByRole(): Promise<Map<string, number>>` (kiosks per role name; the roles routes show it as `kioskCount`)
    - `update(id, changes: Partial<{ name; kind; roles; shows }>)`, `delete(id)` (deletes the user; sessions cascade)
    - `createScreenSession(kioskId, tokenHash, screenName: string | null, connectedBy, now, expiresAt): Promise<ScreenRecord>` (null name → the first free number N for that kiosk, stored as "Screen N" in the farm's language: `Screen N` or `Екран N`)
    - `renameScreen(kioskId, screenId, name)`, `deleteScreen(kioskId, screenId): Promise<string | null>` (returns the session hash)
    - `touchScreen(tokenHash, now, expiresAt): Promise<void>` (updates `expires_at` and `last_seen_at` only when `last_seen_at` is null or older than 60 s)
    - `createPairing(kind, codeHash, secretHash | null, kioskId | null, screenName | null, approvedBy | null, expiresAt)`, `approvePairing(codeHash, kioskId, screenName, approvedBy, now): Promise<boolean>`, `findPairingBySecret(secretHash, now)`, `takeCode(codeHash, now)` (deletes and returns an approved code pairing), `deletePairing(id)`, `deleteExpiredPairings(now)`.

- [ ] **Step 1: Write the failing tests:** `creates a kiosk with the kiosk role and no usable password` (the role comes from `deliverBuiltinRoles` in the test setup); `counts kiosks per role`; `lists kiosks with their screens`; `names screens Screen 1, Screen 2 and reuses a freed number`; `touchScreen moves the expiry and writes last seen at most once a minute` (FakeClock: two touches 30 s apart write last seen once, expiry twice); `deleting a kiosk deletes its sessions`; `takeCode works once and not after expiry`; `approvePairing fails for an expired or unknown code`.
- [ ] **Step 2: Run** `pnpm vitest run packages/db/src/kiosks.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `KioskRepository`.
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(db): kiosk repository`.

### Task 4: Kiosk principals in the auth plugin

**Files:**
- Modify: `packages/api/src/auth/plugin.ts` (`Principal`, `resolvePrincipal`, `registerAuth`, `FastifyContextConfig`)
- Modify: `packages/api/src/routes/auth.ts` (login refuses kiosks; `Me` gains `kiosk`), `packages/api/src/schemas.ts` (`Me`), `packages/api/src/app.ts` (wire `KioskRepository`, `SettingsService` into auth)
- Modify: every route a kiosk may call: add `config.kiosk: true` (list below)
- Modify: `packages/api/src/errors.ts`, `docs/api/errors.md`
- Test: `packages/api/src/routes/kiosk-auth.test.ts`, `packages/api/src/routes/routes.test.ts`

**Interfaces:**
- Consumes: `KioskRepository.findByUser`, `touchScreen` (Task 3); `KIOSK_PERMISSIONS`, `BOARD_PERMISSIONS` (Task 2); `effectiveSettings(..., { kiosk })` (Task 1).
- Produces:
  - `Principal.kiosk: { id: string; kind: KioskKind; shows: KioskShows | null; screenId: string; screenName: string } | null`
  - `FastifyContextConfig.kiosk?: boolean`: routes a kiosk may call. Any other route answers a kiosk principal with 403 `kiosk_forbidden`.
  - `Me.kiosk: { id; name; kind: 'touch' | 'board'; screenName } | null`; for a kiosk, `Me.permissions` is the capped set.
  - `export const KIOSK_SESSION_MIN_TOUCH_MS = 60_000` is in the repository, not here.
- Kiosk allowlist: `GET /api/auth/me`, `POST /api/auth/logout`, `GET /api/events`, `GET /api/settings`, `GET /api/printers`, `GET /api/printers/:id`, printer images and cameras (`GET`), `GET /api/places`, `GET /api/printer-models` (names for large cards), `GET /api/visit`, `GET /api/hold`, `POST /api/printers/plate-cleared`, `POST /api/printers/needs-check/clear`, `PUT /api/printers/:id/mode`, `GET /api/notifications`, the mark-read route, `GET /api/printers/:id/events` (recent events), `POST /api/kiosk/pairings/claim`.

- [ ] **Step 1: Write the failing tests** in `kiosk-auth.test.ts` (create a kiosk with the repository, sign the screen in through `createScreenSession` and a cookie):
  - `a kiosk holds only kiosk-safe permissions even with a stronger role`: the kiosk "Mittens-screen" holds an owner-made role `cat_wranglers` with `users.manage` and `settings.manage` as well as the kiosk-safe ones; `Me.permissions` sorted equals `['notifications.view', 'printers.operate', 'printers.view']`; `Me.kiosk.kind === 'touch'`.
  - `a display board holds printers.view only`.
  - `a kiosk is refused outside its allowlist`: `PUT /api/settings/mine`, `POST /api/tokens`, `GET /api/users`, `PUT /api/settings/farm` → 403 `kiosk_forbidden`.
  - `a kiosk can clear a plate` → 200.
  - `a kiosk session renews itself`: advance the clock 13 days, request, advance 13 days more, `GET /api/auth/me` → 200; then advance 15 days with no request → 401.
  - `a kiosk follows its own session length`: kiosk override `kioskSessionDays: 2`, idle 3 days → 401.
  - `nobody can sign in as a kiosk with a password`: `POST /api/auth/login` with the kiosk's username → 401 `invalid_credentials`.
  - In `routes.test.ts`: `the kiosk allowlist is exactly` the list above (filter `app.routeTable` by the new `kiosk` field; add `kiosk` to `RouteEntry`).
- [ ] **Step 2: Run** `pnpm vitest run packages/api/src/routes/kiosk-auth.test.ts packages/api/src/routes/routes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement:** in `resolvePrincipal`, after `findSession`, call `findByUser(user.id)`; for a kiosk, cap permissions, read its effective `kioskSessionDays` from `SettingsService`, call `touchScreen(hash, now, now + days)`, and fill `Principal.kiosk`. In `registerAuth`'s `onRequest`, refuse a kiosk principal on a route without `config.kiosk`. Login refuses users with a kiosk row before verifying the password (still constant-time with `DUMMY_HASH`). Add `kiosk_forbidden` to the error codes.
- [ ] **Step 4: Run** the tests and the whole API suite (`pnpm vitest run --project @plastic-barrel/api`). Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): kiosk sessions with capped permissions`.

### Task 5: Kiosk management API

**Files:**
- Create: `packages/api/src/routes/kiosks.ts`; register in `packages/api/src/app.ts`
- Modify: `packages/api/src/schemas.ts` (`Kiosk`, `KioskScreen`, `KioskInput`)
- Test: `packages/api/src/routes/kiosks.test.ts`
- Regenerate: sdk

**Interfaces:**
- Consumes: `KioskRepository` (Task 3), `SettingsRepository.setUser/setFarm` and `SettingsService` (existing), `AccountChanges.emit()`.
- Produces routes, all `kiosks.manage`:
  - `GET /api/kiosks` → `Kiosk[]` where `Kiosk = { id, name, kind, roles, shows: { places, printers } | null, screens: { id, name, connectedBy, connectedAt, lastSeenAt }[] }`
  - `POST /api/kiosks` `{ name, kind, roles?, shows? }` → 201 `Kiosk`; `roles` defaults to `['kiosk']`; a `board` gets its own `kioskDisplayStyle: 'small'`. Errors `kiosk_name_taken`, `unknown_roles`, and 400 `admin_role_protected` when any listed role has `is_admin`.
  - `PATCH /api/kiosks/:id` `{ name?, kind?, roles?, shows? }` → `Kiosk`; 404 `kiosk_not_found`; 400 `admin_role_protected` when `roles` includes a role with `is_admin`. The check reads the `is_admin` flag of the stored role, not the name `admin`.
  - `DELETE /api/kiosks/:id` → 204.
  - `GET /api/kiosks/:id/settings` → `{ own, effective }`; `PUT /api/kiosks/:id/settings` with kiosk keys plus `language`, `timeZone`, `animations` (null clears) → same shape; other keys 400 `invalid_setting`.
  - `PUT /api/kiosks/settings` with kiosk keys only → the farm values; lets `kiosks.manage` change them without `settings.manage`.
  - `PATCH /api/kiosks/:id/screens/:screenId` `{ name }`; `DELETE /api/kiosks/:id/screens/:screenId` → 204, deletes the session and calls `accountChanges.emit()` so the screen's event stream closes with 4401.
- Every change calls `accountChanges.emit()`.
- Wiring: `app.ts` passes `kioskCounts: () => kiosks.countByRole()` to the roles routes (built-in roles plan,
  Task 5), so the role list and the delete dialog count kiosks. Until then the count is 0.

- [ ] **Step 1: Write the failing tests:** `lists kiosks with screens`; `creates a kiosk with the kiosk role by default`; `a new board shows small cards`; `refuses a taken name`; `edits roles and shows`; `a kiosk cannot be created with the admin role` (`POST /api/kiosks` "Mittens-screen" with `roles: ['admin']` → 400 `admin_role_protected`, and `GET /api/kiosks` lists no new kiosk); `a kiosk cannot be given the admin role` (`PATCH` of an existing kiosk with `roles: ['kiosk', 'admin']` → 400 `admin_role_protected`, and its roles are unchanged); `any is_admin role is refused, not only admin` (insert an `is_admin` role straight into the test database; the same `POST` and `PATCH` answer 400 `admin_role_protected`); `the last human admin cannot drop admin while kiosks exist` (admin Whiskers is the only user with `admin` and two kiosks exist; removing the role from Whiskers or deleting Whiskers → 400 `last_admin`; once a second person has `admin`, both succeed; kiosks never count); `sets a kiosk's own size and reads it back`; `refuses a non-kiosk setting on a kiosk`; `changes the farm kiosk values with kiosks.manage only` (operator → 403); `disconnecting a screen signs it out at once` (the screen's `GET /api/auth/me` → 401 right after); `deleting a kiosk signs all its screens out`; `the Access user list does not include kiosks` (`GET /api/users` excludes them; add the filter to `listUsers`).
- [ ] **Step 2: Run** `pnpm vitest run packages/api/src/routes/kiosks.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the routes (the `is_admin` check runs before any write, on create and on a change of `roles`), the `listUsers` filter, and `GET /api/kiosks/count` (`users.manage`) → `{ count }` for the Access line in Task 13.
- [ ] **Step 4: Run** the tests, `pnpm api:generate`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): manage kiosks and their screens`.

### Task 6: Signing a screen in: QR pairing and typed codes

**Files:**
- Create: `packages/api/src/routes/kiosk-pairing.ts`, `packages/api/src/rate-limit.ts`
- Test: `packages/api/src/routes/kiosk-pairing.test.ts`, `packages/api/src/rate-limit.test.ts`

**Interfaces:**
- Consumes: `KioskRepository` pairing and screen methods (Task 3), `newToken()` and `hashToken()` from `auth/tokens.ts`, `SESSION_COOKIE`.
- Produces:
  - `POST /api/kiosk/pairings` (public) → `{ code: string (10 chars, A-Z2-9 without look-alikes), secret: string, expiresAt }`.
  - `GET /api/kiosk/pairings/:code` (`kiosks.manage`) → `{ expiresAt }`; 404 `pairing_not_found` when unknown or expired.
  - `POST /api/kiosk/pairings/:code/approve` (`kiosks.manage`) `{ kioskId, screenName }` → 204; 404 `pairing_not_found`, 404 `kiosk_not_found`.
  - `POST /api/kiosk/pairings/claim` (public, `config.kiosk`) `{ secret }` → 202 `{ status: 'waiting' }` while not approved; 200 `Me` with the session cookie once approved (the pairing is deleted); 404 `pairing_not_found` for an unknown or expired secret.
  - `POST /api/kiosks/:id/codes` (`kiosks.manage`) → `{ code: '48312706', expiresAt }`; earlier unused codes for that kiosk stay valid until they expire.
  - `POST /api/kiosk/redeem` (public) `{ code }` → 200 `Me` with the cookie; 400 `wrong_code`; 429 `too_many_attempts` after 5 wrong codes in a minute from one address.
  - `class RateLimit(limit: number, windowMs: number, clock)`, `hit(key): boolean` (true while under the limit), `reset(key)`.
  - Cookie for a kiosk session: same options as login, `expires` = now + the kiosk's `kioskSessionDays`.

- [ ] **Step 1: Write the failing tests:** `pairs a screen by QR` (create → approve as admin → claim → 200 and a working cookie; the screen is listed under the kiosk with the given name and `connectedBy: 'admin'`); `a claim before approval waits` (202); `a wrong secret gets nothing` (404, no `set-cookie`); `a pairing expires after 10 minutes` (approve at 10:01 → 404); `a claim works once`; `only kiosks.manage approves` (operator → 403); `signs a screen in with a typed code` (named `Screen 1`); `a code works once`; `a code expires after 10 minutes`; `five wrong codes in a minute, then 429, then free again after the minute` (FakeClock); `RateLimit` unit cases.
- [ ] **Step 2: Run** the two test files. Expected: FAIL.
- [ ] **Step 3: Implement** the routes and `RateLimit` (keyed by `request.ip`; store hashes of codes and secrets only; clean expired pairings on each create).
- [ ] **Step 4: Run** the tests, `pnpm api:generate`, add the new error codes to `docs/api/errors.md`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): sign a kiosk screen in by QR code or typed code`.

### Task 7: What a kiosk shows

**Files:**
- Create: `packages/api/src/kiosk-shows.ts`
- Modify: `packages/api/src/routes/printers.ts`, `packages/api/src/routes/places.ts`, `packages/api/src/routes/visit.ts`, `packages/api/src/events.ts`
- Test: `packages/api/src/routes/kiosk-shows.test.ts`

**Interfaces:**
- Consumes: `Principal.kiosk.shows` (Task 4).
- Produces: `function showsPrinter(shows: KioskShows | null, printer: { id: string; place: { placeId: string } | null }): boolean` (null shows → true; a printer counts when its id is in `printers` or its place is in `places`); `function showsPlace(shows, placeId): boolean`.
- Unplaced printers are shown only when chosen one by one.

- [ ] **Step 1: Write the failing tests** with a kiosk that shows the place "Window sill" and the printer "Luna": `GET /api/printers` lists the sill's printers and Luna only; `GET /api/printers/:id` for Oreo → 404 `printer_not_found`; `GET /api/places` lists the sill and Luna's place, the latter with only Luna in it; `GET /api/visit` names only shown printers; the event stream sends no `printer` message for Oreo; `POST /api/printers/plate-cleared` with Oreo's id → 404; a kiosk with no shows sees everything.
- [ ] **Step 2: Run** `pnpm vitest run packages/api/src/routes/kiosk-shows.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the filters at each door listed. Places: a place is listed when it is chosen or holds a chosen printer; within it only shown printers appear.
- [ ] **Step 4: Run** the test and the API suite. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): a kiosk shows only its chosen places and printers`.

### Task 8: The animated logo and the "Animations" setting

**Files:**
- Modify: `packages/web/src/app/Brand.tsx` (inline SVG, `animate` prop)
- Create: `packages/web/src/app/motion.ts`
- Modify: `packages/web/src/app/SignIn.tsx`, `packages/web/src/app/Shell.tsx`, `packages/web/src/features/settings/Personalisation.tsx` (`PERSONALISATION_KEYS` + field), `packages/web/src/styles/app.css` (keyframes)
- Test: `packages/web/src/app/Brand.test.tsx`, `packages/web/src/features/settings/Personalisation.test.tsx`

**Interfaces:**
- Consumes: `animations` setting (Task 1).
- Produces:
  - `Brand({ height, animate = 'never' }: { height: number; animate?: 'never' | 'loop' | 'printing' })`
  - `useAnimations(): boolean`: effective `animations === 'on'` and `prefers-reduced-motion` is not `reduce`.
  - `useFarmPrinting(): boolean`: at least one printer in `PRINTERS_KEY` is `printing`.
  - CSS classes `logo-layer` and `logo-nozzle` with the keyframes from `docs/design/kiosk/logo-animation.html` (4 s loop: grow 0-60 %, hold to 85 %, fade to 100 %); the still frame is the logo as drawn (top layer 17.4 wide).
  - A root class `motion-off` on `<html>` when `useAnimations()` is false; app CSS uses it to stop every animation the app owns.

- [ ] **Step 1: Write the failing tests:** `the sign-in logo loops` (`data-animate="loop"` on the SVG); `the sidebar logo plays only while a printer prints` (`printing` fixture → `data-animate="printing"` with class `is-running`; all idle → no class); `animations off shows the still logo` (`animations: 'off'` → no `is-running`, `<html>` has `motion-off`); `reduce motion shows the still logo` (mock `matchMedia('(prefers-reduced-motion: reduce)')`); in Personalisation: `the Animations setting saves for the farm and for me` with `SettingLevels` showing farm and user.
- [ ] **Step 2: Run** `pnpm vitest run packages/web/src/app/Brand.test.tsx packages/web/src/features/settings/Personalisation.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.** Brand keeps `aria-label="plastic-barrel"` and `role="img"`; the nozzle is `aria-hidden`.
- [ ] **Step 4: Run** the tests; `pnpm i18n:extract`, translate, `pnpm i18n:check`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): animated logo and the Animations setting`.

### Task 9: Sign-in "Kiosk mode", the connect screen and `/pair`

**Files:**
- Create: `packages/web/src/features/kiosk/ConnectScreen.tsx`, `packages/web/src/features/kiosk/CodeRing.tsx`, `packages/web/src/features/kiosk/Keypad.tsx`, `packages/web/src/features/kiosk/kioskDevice.ts`, `packages/web/src/features/kiosk/PairPage.tsx`, `packages/web/src/pages/PairPage.tsx`
- Modify: `packages/web/src/app/SignIn.tsx`, `packages/web/src/app/Root.tsx`, `packages/web/src/app/router.tsx` (`/pair` with `validateSearch` for `code`), `packages/web/src/app/session.ts`
- Test: `packages/web/src/features/kiosk/ConnectScreen.test.tsx`, `packages/web/src/features/kiosk/PairPage.test.tsx`, `packages/web/src/app/SignIn.test.tsx`

**Interfaces:**
- Consumes: the pairing routes (Task 6), `Me.kiosk` (Task 4), `Brand` (Task 8).
- Produces:
  - `kioskDevice.ts`: `isKioskDevice(): boolean`, `markKioskDevice()`, `forgetKioskDevice()` (local storage key `pb.kiosk`, wrapped in try/catch).
  - `ConnectScreen()`: QR (`uqr` `renderSVG` of `${location.origin}/pair?code=${code}`), `CodeRing({ expiresAt, now })` (SVG ring, accessible name "The code changes in {n} minutes"), `Keypad({ value, onChange, onComplete, invalid })` (8 slots in two groups of four; keys 1-9, 0, Delete; at least 72 × 48 px at 100 %). It creates a pairing, polls `claim` every 2 s, fetches a new pairing at expiry, and on 200 sets `ME_KEY`. "Sign in with a password" calls `forgetKioskDevice()`.
  - `Root`: when `me === null` and `isKioskDevice()`, render `ConnectScreen` instead of `SignIn`. When `me.kiosk` is set, call `markKioskDevice()` and render `KioskShell` (Task 10).
  - `SignIn`: an "or" divider and the "Kiosk mode" button (Carbon `Screen`, hint "For a shared screen at the farm"), which calls `markKioskDevice()` and shows `ConnectScreen`.
  - `/pair?code=…`: `PairPage` lists kiosks (radio cards: name, kind, roles), "Screen name", "Connect"; without `kiosks.manage` it shows "Only people allowed to manage kiosks can connect a screen."; an expired code shows the error and a link to the Kiosks tab; success shows "Screen connected".

- [ ] **Step 1: Write the failing tests:** `the sign-in page offers kiosk mode`; `a signed-out kiosk device shows the connect screen` (Review Focus 1); `the connect screen signs in once the pairing is approved` (fake fetch: claim answers 202, then 200 → `ME_KEY` set; uses the test clock to advance 2 s); `the QR code holds the pair address` (the QR `<svg>` carries `data-value` with the encoded text; assert it equals `http://localhost:3000/pair?code=K7M2QXB9RT` for the fake pairing); `typing eight digits sends the code`; `a wrong code clears the boxes and says so`; `a new pairing is fetched when the code expires`; `PairPage connects a screen`; `PairPage tells a person without kiosks.manage`.
- [ ] **Step 2: Run** the three test files. Expected: FAIL.
- [ ] **Step 3: Implement.** The connect screen sets the root size to 150 % while it is shown.
- [ ] **Step 4: Run** the tests; i18n extract, translate, check. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): connect a kiosk screen by QR code or typed code`.

### Task 10: The kiosk shell

**Files:**
- Create: `packages/web/src/features/kiosk/KioskShell.tsx`, `KioskBar.tsx`, `ScreenSaver.tsx`, `NotOnThisScreen.tsx`, `useIdle.ts`, `useWakeLock.ts`, `kioskSettings.ts`
- Modify: `packages/web/src/app/Root.tsx`, `packages/web/src/app/router.tsx` (route `/printers`)
- Create: `packages/web/src/pages/PrintersPage.tsx`
- Test: `packages/web/src/features/kiosk/KioskShell.test.tsx`, `ScreenSaver.test.tsx`, `useWakeLock.test.ts`

**Interfaces:**
- Consumes: `Me.kiosk`, the kiosk settings (Task 1), `Brand` (Task 8), `useEvents`, `ConnectionBanner`, `HoldBanner`.
- Produces:
  - `useKioskSettings(): { size: 100 | 125 | 150; style; places; backToOverviewMin; screenSaverMin; keepAwake: boolean }` from `useSettings().data.effective`.
  - `KioskShell({ me })`: sets `document.documentElement.style.fontSize` to the size (removes it on unmount); top strip (Brand `animate="printing"`, live dot, clock), banners, `<Outlet/>` or `NotOnThisScreen` for routes outside `/`, `/printers`, `/printers/$printerId`, `/notifications`; `KioskBar` (Overview, Printers, Notifications with `UnreadBadge`). A `board` renders `BoardView` (Task 12) and no bar.
  - `useIdle(minutes: number, onIdle: () => void)`: resets on `pointerdown` and `keydown`; 0 disables.
  - `ScreenSaver({ open, onWake, needCount })`: a full-screen layer that takes the `pointerdown` (prevents default, stops propagation) and closes; logo `animate="loop"`, clock, count line, hint.
  - `useWakeLock(enabled: boolean)`: `navigator.wakeLock.request('screen')`, again on `visibilitychange` to visible; a no-op when the API is missing.
  - `/printers`: kiosk → `KioskPrinters` (Task 11); anyone else → redirect to `/`.

- [ ] **Step 1: Write the failing tests:** `the shell has no sidebar and a bottom bar of three`; `size 150 sets the root font size`; `an admin page shows Not on this screen with a way back`; `after 2 idle minutes the printer page goes back to the overview`; `the screen saver comes after 5 idle minutes and the first touch only wakes` (Review Focus 5: the `Cleared` handler is not called); `the saver counts printers that need you`; `a board shows no saver and no bar`; `keep awake requests a wake lock and asks again when the page is visible again`; `/printers sends a person to the farm page`.
- [ ] **Step 2: Run** the test files. Expected: FAIL.
- [ ] **Step 3: Implement.** Use the test clock for idle timers (`ClockContext`), not `setTimeout` on real time.
- [ ] **Step 4: Run** the tests; i18n. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): kiosk shell with bottom bar, screen saver and wake lock`.

### Task 11: Kiosk pages: overview, printers, printer, notifications

**Files:**
- Create: `packages/web/src/features/kiosk/KioskOverview.tsx`, `FarmCounts.tsx`, `KioskPrinters.tsx`, `KioskPrinter.tsx`
- Modify: `packages/web/src/pages/FarmPage.tsx`, `packages/web/src/pages/PrinterPage.tsx`, `packages/web/src/features/farm/NeedsYou.tsx` (`variant`), `packages/web/src/features/farm/NextVisit.tsx` (`variant`), `packages/web/src/features/farm/Places.tsx` and `PrinterTile.tsx` (photo rule), `packages/web/src/features/farm/display.ts`
- Test: `packages/web/src/features/kiosk/KioskPages.test.tsx`

**Interfaces:**
- Consumes: `NeedsYou`, `NextVisit`, `Places`, `PlateClearPanel`, `NeedsCheckPanel`, `PrintPanel`, `HeatersPanel`, `RecentEvents`, `Cameras`, `ModeSwitch` (existing), `useKioskSettings` (Task 10).
- Produces:
  - `NeedsYou` prop `variant?: 'page' | 'kiosk'`: kiosk rows at least 64 px, 168 px wide buttons, the check button reads "Checked" (aria "Mark {name} as checked" stays), details wrap.
  - `NextVisit` prop `variant?: 'page' | 'kiosk'`: no printer names, no "I'm going", no reminder lines; "The round after {time}" only.
  - `FarmCounts({ printers })`: "On the farm now" with Printing, Heating, Need you, Idle, Offline, Out of service; zero in the faint colour.
  - `useFarmDisplay()` returns the kiosk's `kioskDisplayStyle`/`kioskDisplayPlaces` for a kiosk (device `computer`); `Places` hides `StyleMenu` when `onStyleChange` is omitted.
  - Kiosk places fit the screen: cells are `minmax(0, 16rem)` instead of a fixed width. Each `PrinterTile` inside the kiosk shell is an inline-size container, and `@container (max-width: 13rem)` hides its photo. Outside the kiosk shell nothing changes.
  - `KioskPrinter({ printerId })`: Back (to the tab the person came from, else Printers), name and place, `ModeSwitch`; left camera and heaters; right action panel, print, three recent events. No System tab, no settings link.
  - Notifications: the existing `NotificationsView` inside the kiosk shell; "Delete all" already hides without `notifications.manage`.

- [ ] **Step 1: Write the failing tests:** `the kiosk overview shows the visit, counts and Needs you side by side`; `kiosk check rows say Checked`; `the kiosk overview has no I'm going and no farm menu`; `nothing to do shows Nothing needs you with the next end time`; `kiosk printers use the kiosk display style and have no style menu`; `kiosk cards sit in a container that hides the photo below 13rem` (assert the class that sets `container-type` and the rule is present; jsdom does not lay out); `the kiosk printer page has Back, the mode switch and Cleared, and no System tab`.
- [ ] **Step 2: Run** `pnpm vitest run packages/web/src/features/kiosk/KioskPages.test.tsx` and the existing farm tests. Expected: new cases FAIL, existing PASS.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests, the whole web project, i18n. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): kiosk overview, printers and printer pages`.

### Task 12: Display board

**Files:**
- Create: `packages/web/src/features/kiosk/BoardView.tsx`
- Test: `packages/web/src/features/kiosk/BoardView.test.tsx`

**Interfaces:**
- Consumes: `NextVisit variant="kiosk"`, `FarmCounts`, `NeedsYou` with `canOperate={false}`, `Places` without fold buttons (a `foldable={false}` prop that renders headings as plain text and every place open).
- Produces: `BoardView()`: three columns (220 px, 400 px, rest), no buttons, no bar.

- [ ] **Step 1: Write the failing tests:** `the board shows visit, Needs you and places on one screen`; `the board has no buttons` (`queryAllByRole('button')` is empty); `the board uses small cards by default` (a new board's own setting from Task 5).
- [ ] **Step 2: Run** the test. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): kiosk display board`.

### Task 13: Farm settings → Kiosks

**Files:**
- Create: `packages/web/src/features/kiosk/KiosksTab.tsx`, `KioskDialog.tsx`, `CodeDialog.tsx`, `ShowsField.tsx`, `queries.ts`
- Modify: `packages/web/src/features/settings/settingsTabs.ts` (`FARM_SETTINGS_TABS` adds `'kiosks'`), `FarmSettingsView.tsx` (tab visible with `kiosks.manage`; General and Personalisation only with `settings.manage`), `packages/web/src/app/Shell.tsx` (`Farm settings` nav for `settings.manage` or `kiosks.manage`), `packages/web/src/features/access/UsersPanel.tsx` (the line "Kiosks: {n}. They are managed in Farm settings → Kiosks.")
- Test: `packages/web/src/features/kiosk/KiosksTab.test.tsx`

**Interfaces:**
- Consumes: the kiosk routes (Tasks 5 and 6), `SettingLevels` (shows "Farm · Kiosk" for kiosk keys: map scope `kiosk` to the Carbon `Screen` icon and the tooltip word "Kiosk"), `CodeRing` (Task 9).
- Produces: `KiosksTab()`: kiosk cards (kind icon, name, "Touch screen · operator", Edit, Connect a screen) with screen rows (online within 2 min, connected by and when, last seen, Disconnect with a confirmation, rename on click); the "Every kiosk" form saved with `PUT /api/kiosks/settings`. `KioskDialog({ kiosk | null })`: Name, Kind, Roles (with permission hints; roles with `is_admin` are not listed), the cap note, Shows (`ShowsField`: "All places" or a checklist of places and single printers), Own settings (kiosk keys, language, time zone, animations; empty fields show "Farm: {value}"). `CodeDialog({ kioskId })`: the 8-digit code in two groups, the ring, New code, Done.

- [ ] **Step 1: Write the failing tests:** `the Kiosks tab lists kiosks and their screens`; `a screen seen a minute ago is online now`; `Disconnect asks first and removes the screen`; `Add a kiosk ticks the kiosk role`; `the kiosk dialog lists no is_admin role` (the roles API returns `admin` with `isAdmin: true` and an owner-made "Cat wrangler"; the dialog offers "Cat wrangler" and not `admin`); `a stale role list that still holds admin shows the server's refusal in the dialog`; `a kiosk's own size saves`; `the farm kiosk values save with kiosks.manage alone`; `Connect a screen shows an 8-digit code`; `the tab is hidden without kiosks.manage`; `a person with only kiosks.manage sees Farm settings with only the Kiosks tab`; `the Access users list says how many kiosks there are`.
- [ ] **Step 2: Run** the test. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test, the web project, i18n. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): manage kiosks in the farm settings`.

### Task 14: Spec and docs

**Files:**
- Modify: `docs/superpowers/specs/2026-10-25-farm-manager-design.md`, `docs/api/permissions.md`, `docs/api/events.md`, `docs/api/errors.md` (check complete), `README.md` or the user docs if they list roles

- [ ] **Step 1: Spec.** Add section **4.16 Kiosks** (`{4.16.1}`…) from the kiosk design's sections 1-13 in
  spec style (short numbered paragraphs, cat examples). Update `{6.2}` (built-in roles add `kiosk`, which is an entry in the `BUILTIN_ROLES` constant, not a migration;
  permissions declare whether a kiosk may hold them), add `{6.6}` sessions (normal sessions last 14 days
  from sign-in; kiosk sessions renew), update `{9.4a}` (the `animations` setting, the Kiosks tab, kiosk
  settings with farm and kiosk levels), and change `{12.4o}` to "implemented, see 4.16". Mark the kiosk
  design doc as built.
- [ ] **Step 2: Permissions doc.** `kiosks.manage` row; a "Kiosks" section: the kiosk-safe set, the board's view-only cap, and the warning that whoever holds `kiosks.manage` can connect a screen with `printers.operate`.
- [ ] **Step 3: Events doc.** A kiosk's stream closes with 4401 when its screen is disconnected; kiosks only receive printers they show.
- [ ] **Step 4: Run** `pnpm check` and `node tools/private-terms/check.ts --staged` after staging. Expected: PASS, no private terms.
- [ ] **Step 5: Commit** `docs: kiosk mode in the design and API docs`.
