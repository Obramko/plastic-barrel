# M1.2 Farm Runtime, Hooks, API and Access Control Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A running server that keeps live state for every printer in the database, publishes it through a documented REST API and a WebSocket event stream, records notifications, and protects everything with accounts, roles and API tokens.

**Architecture:** `@plastic-barrel/core` gains tapable hooks and a `FarmRuntime` that owns adapters, applies the printer reducer, persists runtime changes through a storage interface and emits events. `@plastic-barrel/db` gains the schema for users, roles, sessions, tokens, notifications and system state. `@plastic-barrel/api` is a Fastify app: TypeBox schemas, OpenAPI 3.1, cookie sessions and bearer tokens, permission checks per route, and a bridge that turns core hooks into WebSocket events. `@plastic-barrel/sdk` is a typed client generated from the OpenAPI document.

**Tech Stack:** fastify 5.12, @fastify/swagger 9.9, @fastify/websocket 11.3, @fastify/cookie 11.1, @fastify/type-provider-typebox 6.3 with typebox 1.4, tapable 2.3, openapi-typescript 7.13, openapi-fetch 0.17, Node 24 `crypto.argon2`.

**Spec:** sections 4.1.4–4.1.6, 4.7.4, 4.8.1, 5.1, 5.3, 6, 7.2, 9.4; ADRs 0004, 0005, 0007.

## Global Constraints

- All M0/M1.1 constraints apply (Clock injection, English, no private terms, trailer on commits, read-only access to real printers).
- No route is reachable without authentication except `POST /api/auth/login`, `GET /api/health` and `GET /api/openapi.json`.
- The API never returns printer API keys, password hashes or token hashes.
- Passwords are hashed with Node's built-in `crypto.argon2` (argon2id). API tokens are random 32-byte values shown once as `pb_<base64url>`; only their SHA-256 hash is stored.
- Configuration comes from the environment only for bootstrap: `DATABASE_URL`, `PB_SECRET_KEY`, `PORT` (default 8080), `PB_BOOTSTRAP_ADMIN` and `PB_BOOTSTRAP_PASSWORD` (create the first admin when no user exists).
- Permissions (spec 6): `printers.view`, `printers.operate` (modes, needs-check), `printers.manage` (add, edit, remove), `notifications.view`, `users.manage`, `roles.manage`, `tokens.own`. Default roles: `admin` (all), `operator` (`printers.view`, `printers.operate`, `notifications.view`, `tokens.own`), `viewer` (`printers.view`, `notifications.view`).
- Branch `feat/m1-2-api` stacked on `feat/m1-1-printer-domain`.

## Review Focus

1. A route added without a permission check would be reachable anonymously. A test walks every registered route and asserts 401 without credentials, except the three public ones. Task 5.
2. Secrets leaking through the API: printer keys, password hashes, token hashes. Tests assert response bodies of every printer, user and token route contain none of them. Tasks 4 and 5.
3. The manager is killed without a clean stop: on the next start every printer must get the `unclean_shutdown` latch and new starts stay blocked (spec 4.7.4). Task 2.
4. WebSocket clients without credentials, or without `printers.view`, must not receive printer events. Task 6.
5. A hook listener that throws (a broken extension) must not stop the runtime from processing later snapshots. Task 1.

---

### Task 1: Hooks and guard runner in core

**Files:** create `packages/core/src/hooks.ts`, `packages/core/src/hooks.test.ts`; add `tapable` 2.3.3 to core dependencies.

**Interfaces:**
- `interface PrinterView { id: string; name: string; tags: string[]; grid: { x: number; y: number } | null; mode: PrinterMode; needsCheck: { reason: NeedsCheckReason } | null; state: TechnicalState; snapshot: PrinterSnapshot; capabilities: Capability[]; remainingS: number | null }`
- `type NotificationKind = 'print_finished' | 'print_failed' | 'print_cancelled' | 'needs_check' | 'printer_offline' | 'printer_online'`
- `interface FarmNotification { id: string; kind: NotificationKind; printerId: string; printerName: string; createdAt: Date }`
- `interface FarmHooks { printerUpdated: AsyncParallelHook<[PrinterView]>; notification: AsyncParallelHook<[FarmNotification]>; beforeStart: AsyncSeriesBailHook<[GuardContext], GuardVerdict | undefined> }`
- `interface GuardContext { printer: PrinterView }`, `type GuardVerdict = { allow: false; reason: string }`
- `function createFarmHooks(): FarmHooks`
- `async function callSafely<T>(hook: AsyncParallelHook<[T]>, value: T, onError: (error: unknown, tapName: string) => void): Promise<void>` — calls every tap separately so one throwing tap does not stop the others.
- `async function runGuards(hook, context, options: { timeoutMs: number; onTimeout: 'block' | 'allow' }): Promise<{ allowed: boolean; reason: string | null }>` — each tap gets its own timeout; a timed-out tap blocks or allows per policy (spec 5.1.5).

- [ ] Tests first: a throwing tap does not prevent the next tap from receiving the value and `onError` gets the tap name (Review Focus 5); guards: no taps → allowed; first veto wins; a hanging tap with `block` → not allowed with reason `timeout:<tap>`; with `allow` → allowed. Use short real timeouts (20 ms).
- [ ] Implement, `pnpm check`, commit `feat(core): add farm hooks with safe calls and guard timeouts`.

### Task 2: Farm runtime

**Files:** create `packages/core/src/farm.ts`, `packages/core/src/farm.test.ts`.

**Interfaces:**
- `interface FarmStore { listPrinters(): Promise<StoredPrinter[]>; getSecret(id: string): Promise<string | null>; saveRuntime(id: string, runtime: StoredRuntime): Promise<void>; markRunning(): Promise<boolean /* true when the previous run did not stop cleanly */>; markStopped(): Promise<void>; addNotification(n: Omit<FarmNotification, 'id'>): Promise<FarmNotification> }`
- `interface StoredPrinter { id: string; name: string; adapter: string; baseUrl: string; tags: string[]; grid: { x: number; y: number } | null; mode: PrinterMode; needsCheck: { reason: NeedsCheckReason } | null; everConnected: boolean; plateCleared: boolean }`
- `type StoredRuntime = Pick<PrinterRuntime, 'mode' | 'needsCheck' | 'everConnected' | 'plateCleared'>`
- `type AdapterFactory = (printer: StoredPrinter, secret: string | null) => PrinterAdapter`
- `class FarmRuntime` with `constructor(deps: { store: FarmStore; adapters: AdapterFactory; hooks: FarmHooks; clock: Clock; onHookError?: (error: unknown, tap: string) => void })`, `start(): Promise<void>`, `stop(): Promise<void>`, `views(): PrinterView[]`, `view(id): PrinterView | null`, `reload(id: string): Promise<void>` (after create/update/delete), `setMode(id, mode): Promise<PrinterView>`, `clearNeedsCheck(ids: string[]): Promise<PrinterView[]>`.

Behaviour: on start, `markRunning()`; when it reports an unclean previous run, every printer gets `unclean_shutdown` (persisted). Each adapter snapshot runs `applySnapshot`; a changed stored runtime is saved; every snapshot produces `printerUpdated`. Notifications are created (store, then hook) when: a latch is newly set (`needs_check`), the job transitions printing→complete/cancelled/error (`print_finished`/`print_cancelled`/`print_failed`), connection online↔unreachable (`printer_offline`/`printer_online`, not on the first connection). `lastKlippy` and `lastJobState` live in memory only.

- [ ] Tests first with a fake adapter (pushes snapshots on demand) and an in-memory store: latch persisted on first connection; unclean previous run latches every printer (Review Focus 3); clean `stop()` calls `markStopped`; `setMode` persists and leaving out-of-service latches; `clearNeedsCheck` clears several printers; a print finishing produces one `print_finished` notification; a throwing `printerUpdated` tap does not stop later updates; `reload` starts an adapter for a new printer and stops it for a removed one.
- [ ] Implement, `pnpm check`, commit `feat(core): add the farm runtime`.

### Task 3: Database schema for accounts, notifications and system state

**Files:** create `packages/db/src/migrations/0002-accounts.ts`, `packages/db/src/accounts.ts`, `packages/db/src/notifications.ts`, `packages/db/src/system.ts`, `packages/db/src/accounts.test.ts`, `packages/db/src/notifications.test.ts`; modify `database.ts`, `migrations.ts`, `index.ts`, `printers.ts` (add `update` and `delete`).

Tables: `users(id uuid pk, username text unique not null, password_hash text not null, created_at)`, `roles(name text pk, permissions text[] not null, builtin boolean not null default false)`, `user_roles(user_id fk cascade, role text fk cascade, pk(user_id, role))`, `sessions(id text pk /* sha256 of the cookie value */, user_id fk cascade, expires_at timestamptz)`, `api_tokens(id uuid pk, user_id fk cascade, name text, token_hash text unique, permissions text[], created_at, last_used_at timestamptz null)`, `notifications(id uuid pk, kind text, printer_id uuid null fk set null, printer_name text, created_at, read_at timestamptz null)`, `system_state(key text pk, value jsonb)`. The migration inserts the three default roles with `builtin = true`.

**Interfaces:** `AccountRepository` (`createUser(username, passwordHash, roles)`, `findUserByUsername`, `getUser(id)` with roles and effective permissions, `listUsers`, `setUserRoles`, `deleteUser`, `listRoles`, `upsertRole(name, permissions)`, `deleteRole` (refuses builtin), `createSession(userId, tokenHash, expiresAt)`, `findSession(tokenHash, now)`, `deleteSession(tokenHash)`, `createToken`, `findToken(tokenHash)`, `touchToken(id, now)`, `listTokens(userId)`, `deleteToken(userId, id)`, `countUsers`), `NotificationRepository` (`add`, `list({ limit, unreadOnly })`, `markRead(ids, now)`), `SystemStateRepository` (`markRunning(): Promise<boolean>`, `markStopped()`). Time values come in as parameters, never from `Date.now()`.

- [ ] Tests first against the test database: user with roles resolves permissions as the union; deleting a builtin role fails; sessions expire by the `now` argument; token lookup by hash; notification list order and unread filter; `markRunning` returns false first time, true after a run that never called `markStopped`.
- [ ] Implement, `pnpm check`, commit `feat(db): add accounts, notifications and system state`.

### Task 4: API skeleton, authentication and access control

**Files:** create `packages/api/package.json`, `tsconfig.json`, `src/app.ts`, `src/auth/passwords.ts`, `src/auth/tokens.ts`, `src/auth/plugin.ts`, `src/permissions.ts`, `src/routes/auth.ts`, `src/routes/users.ts`, `src/routes/roles.ts`, `src/routes/tokens.ts`, `src/test-app.ts`, tests next to each module.

**Interfaces:**
- `function buildApp(deps: AppDeps): Promise<FastifyInstance>` where `AppDeps = { farm: FarmRuntime; accounts: AccountRepository; notifications: NotificationRepository; printers: PrinterRepository; hooks: FarmHooks; clock: Clock; cookieSecure: boolean }`.
- `hashPassword(plain): Promise<string>` / `verifyPassword(plain, hash): Promise<boolean>` (argon2id, encoded as `argon2id$<params>$<salt>$<hash>`).
- `newToken(): { value: string; hash: string }`, `hashToken(value): string`.
- Requests authenticate with cookie `pb_session` (httpOnly, sameSite `lax`, 14 days) or `Authorization: Bearer pb_…`. `request.principal = { userId, permissions: Set<string>, via: 'session' | 'token' }`. A token's permissions are the intersection of its stored permissions and its owner's current permissions.
- Route option `config: { permission: Permission | null }`; a global hook rejects with 401 (no principal) or 403 (missing permission). Routes without the option fail at registration (startup error), so a forgotten check cannot ship.
- Routes: `POST /api/auth/login {username, password}` → sets cookie, returns `me`; `POST /api/auth/logout`; `GET /api/auth/me` → `{ id, username, roles, permissions }`; `GET/POST /api/users`, `PATCH/DELETE /api/users/:id` (`users.manage`); `GET/PUT/DELETE /api/roles/:name`, `GET /api/roles` (`roles.manage`); `GET/POST /api/tokens`, `DELETE /api/tokens/:id` (`tokens.own`, own tokens only; POST returns the token value once); `GET /api/health` and `GET /api/openapi.json` public.
- OpenAPI 3.1 via `@fastify/swagger`, every route with TypeBox request and response schemas.

- [ ] Tests first (Fastify `inject`, test database, fake farm): login sets a cookie and wrong password gives 401 with the same message as an unknown user; `me` works with the cookie and with a bearer token; a token cannot exceed its owner's permissions; viewer gets 403 on `users.manage` routes; responses never include `password_hash`, `token_hash` or the token value except on creation (Review Focus 2); registering a route without `config.permission` throws.
- [ ] Implement, `pnpm check`, commit `feat(api): add authentication, roles and API tokens`.

### Task 5: Printer and notification routes

**Files:** create `packages/api/src/routes/printers.ts`, `packages/api/src/routes/notifications.ts`, `packages/api/src/routes/routes.test.ts`, `packages/api/src/routes/printers.test.ts`.

Routes: `GET /api/printers` → `PrinterView[]` (`printers.view`); `GET /api/printers/:id`; `POST /api/printers {name, baseUrl, apiKey|null, tags?, grid?}` (`printers.manage`, then `farm.reload`); `PATCH /api/printers/:id {name?, baseUrl?, apiKey?, tags?, grid?}` (`printers.manage`); `DELETE /api/printers/:id` (`printers.manage`); `PUT /api/printers/:id/mode {mode}` (`printers.operate`); `POST /api/printers/needs-check/clear {ids}` (`printers.operate`, spec 4.1.6); `GET /api/notifications?unread=true&limit=50`, `POST /api/notifications/read {ids}` (`notifications.view`).

- [ ] Tests first: the route walk (Review Focus 1: every route except the three public ones gives 401 anonymously); creating a printer never echoes the key and `GET` never shows it; mode change and bulk clear go through the farm runtime; viewer can list but not change mode.
- [ ] Implement, `pnpm check`, commit `feat(api): add printer and notification routes`.

### Task 6: WebSocket event stream (the bridge)

**Files:** create `packages/api/src/events.ts`, `packages/api/src/events.test.ts`.

`GET /api/events` upgrades to WebSocket after the same authentication (cookie or `?token=` is not accepted; bearer header or cookie only). Messages: `{ "type": "printer", "printer": PrinterView }` for clients with `printers.view`; `{ "type": "notification", "notification": FarmNotification }` for `notifications.view`. On connect the server sends one `printer` message per printer. The bridge taps `hooks.printerUpdated` and `hooks.notification` under the tap name `remote-api`. Updates per printer are throttled to at most one message per 500 ms (latest wins). Document the messages in `docs/api/events.md` (AsyncAPI-style YAML block).

- [ ] Tests first: unauthenticated upgrade is refused (Review Focus 4); a viewer receives printer updates; a token without `printers.view` receives no printer messages; throttling collapses a burst into the latest state.
- [ ] Implement, `pnpm check`, commit `feat(api): stream farm events over WebSocket`.

### Task 7: Server entry point and local run

**Files:** create `packages/api/src/main.ts`, `packages/api/src/config.ts`, `packages/api/src/config.test.ts`; modify root `package.json` (`dev:server`), `AGENTS.md`, `CONTRIBUTING.md` (running the server locally).

`node packages/api/src/main.ts` reads env (`config.ts` validates and gives clear errors), migrates, bootstraps the first admin when `PB_BOOTSTRAP_ADMIN`/`PB_BOOTSTRAP_PASSWORD` are set and no user exists, starts the farm runtime with the Moonraker adapter factory, listens, and on SIGINT/SIGTERM stops the farm cleanly (`markStopped`). Local env lives in `.local-data/server.env` (gitignored).

- [ ] Tests first for `config.ts` (missing `DATABASE_URL`, bad key, default port).
- [ ] Run against the simulator (a `dev:sim` script that starts three simulated printers) and against the owner's printers read-only (import from `.local-data/printers.json` through the API). Check `GET /api/printers` shows live states; stop with SIGINT and confirm a restart does not latch `unclean_shutdown`; kill with SIGKILL and confirm it does.
- [ ] `pnpm check`, commit `feat(api): add the server entry point`.

### Task 8: Generated client SDK

**Files:** create `packages/sdk/package.json`, `src/index.ts`, `src/schema.d.ts` (generated, committed), `tools/openapi/export.ts`, `packages/sdk/src/sdk.test.ts`; root script `api:generate`.

`tools/openapi/export.ts` builds the app with stub dependencies, writes `packages/sdk/openapi.json`, and runs openapi-typescript into `src/schema.d.ts`. `createPlasticBarrelClient(baseUrl, options: { token?: string; fetch?: typeof fetch })` wraps openapi-fetch with the bearer header.

- [ ] Test: start the app on a random port with the test database, log in through a token, list printers with the generated client; a check that `schema.d.ts` is up to date (`api:generate` produces no diff).
- [ ] Commit `feat(sdk): add a typed client generated from OpenAPI`.

### Task 9: Pull request

- [ ] Final whole-branch review (most capable model) with this Review Focus; fix Critical and Important with tests.
- [ ] `pnpm check`, private terms check over the branch diff.
- [ ] Push `feat/m1-2-api`, open the PR against `feat/m1-1-printer-domain` (stacked), AI disclosure section, trap line last, note that CI does not run.
