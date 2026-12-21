# AI key expiry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remind the people who manage farm settings a month and a week before an AI key's date, and tell them when a daily check finds the key rejected.

**Architecture:** Two new farm notification kinds on the `log` shelf, addressed to a new `settingsManagers` audience. The pure timing rules live in `@plastic-barrel/core` (`ai/key-expiry.ts`); a server runner `AiKeyWatch` in `packages/api` runs them hourly over the connections, probes picked keys once a day and records manual checks. The web card shows the date and the state and gets **Replace key**.

**Tech Stack:** TypeScript, Kysely/PostgreSQL, Fastify + TypeBox, React + Lingui, vitest.

**Spec:** `docs/superpowers/specs/2026-12-21-ai-key-expiry-design.md`

## Global Constraints

- Domain code never reads the system time; it takes a `Clock` or a `now`.
- Days are counted in the farm's time zone (`effectiveSettings(farm).timeZone`), with `localDate` and `addDays` from `core/src/local-time.ts`.
- Reminder at 30 days or fewer before `keyValidUntil`, again at 7 days or fewer; no setting.
- Both kinds: `log` shelf, `recipientIds` = people with `notifications.view` and `settings.manage`, `toGroupChats: false`, `toPrivateChats: false`.
- Notification fields: `reason` = connection id, `printerName` = connection name, `detail` = `YYYY-MM-DD` then, when any use picks it, a space and the use ids joined by commas.
- Key rejected = HTTP 401 or 403 only.
- Migration number `0157`; every new column described with `describeTable`; `pnpm docs:schema` after it.
- Run only the touched tests (`pnpm exec vitest run <files>`) and the touched packages' typecheck; the coordinator runs the full check.

## Review Focus

- A connection whose date is already past when entered: one reminder (the week one), text "expired on …", never repeated each hour. Test in Task 1 (`reminderAction`) and Task 4.
- A server restart between the month and week reminders: the week one still renews the month one, judged from the open notification's `createdAt`, not memory. Test in Task 4.
- A connection removed while a notice is open: both close as `connection_removed`, and `settleRemoved` must not close them as `printer_removed` because `printerName` is set. Test in Task 2 and Task 4.
- A provider down for days: no notice, `key_rejected_at` untouched, at most one probe per 24 h. Test in Task 4.
- A person without `settings.manage`, and the chats: never get either kind. Test in Task 2 (route) and Task 4 (audience passed).

---

### Task 1: Timing rules in core

**Files:**
- Create: `packages/core/src/ai/key-expiry.ts`, `packages/core/src/ai/key-expiry.test.ts`
- Modify: `packages/core/src/ai/index.ts` (export), `packages/core/src/ai/text-model.ts` (failure `key_rejected`)

**Interfaces:**
- Produces:
  - `REMIND_MONTH_DAYS = 30`, `REMIND_WEEK_DAYS = 7`
  - `daysLeft(validUntil: string, today: string): number` (negative once past)
  - `reminderAction(validUntil: string, today: string, open: { raisedOn: string } | null): 'none' | 'raise' | 'renew'`
  - `keyDetail(date: string, uses: readonly string[]): string` and `parseKeyDetail(detail: string | null): { date: string; uses: string[] } | null`
  - `TextModelFailure` gains `'key_rejected'`

- [ ] **Step 1: Write the failing tests**: `daysLeft('2027-03-21','2027-03-14') === 7`, `daysLeft('2027-03-21','2027-03-22') === -1`; `reminderAction` gives `'none'` at 31 days, `'raise'` at 30 with nothing open, `'none'` at 20 with one raised at 30, `'renew'` at 7 with one raised on the 30-day day, `'none'` at 7 with one raised at 7, `'raise'` once for a past date with nothing open, `'none'` for a past date with one open raised after the week mark; `keyDetail('2027-03-21', ['colour_suggestions'])` round-trips through `parseKeyDetail`, `keyDetail('2027-03-21', [])` is `'2027-03-21'`, `parseKeyDetail('junk')` is null.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/core/src/ai/key-expiry.test.ts`: FAIL, module missing.
- [ ] **Step 3: Implement.** `renew` when days left ≤ 7 and the open one was raised more than 7 days before the date.
- [ ] **Step 4: Run** the test: PASS.
- [ ] **Step 5: Commit** `feat(core): timing rules for AI key reminders`.

### Task 2: Notification kinds, closings, audience

**Files:**
- Modify: `packages/core/src/hooks.ts` (kinds with doc comments), `packages/core/src/notification-closing.ts` (`CLOSE_REASONS` + `CLOSING_KINDS`), `packages/core/src/notification-route.ts` (`LOG_KINDS`), `packages/core/src/farm.ts` (`openFarmNotifications`, `settleRemoved` exclusion, `announce` accepts `about.name`), `packages/api/src/recipients.ts` (`settingsManagers`), `packages/api/src/schemas.ts` (reason/detail descriptions), `packages/channel-kit/src/messages.ts` (a line and the closings, which every kind needs)
- Test: `packages/core/src/notification-route.test.ts`, `packages/core/src/farm.test.ts`, `packages/api/src/recipients.test.ts` if present

**Interfaces:**
- Produces:
  - kinds `'ai_key_expiring' | 'ai_key_rejected'`
  - close reasons `'reminded_again' | 'key_replaced' | 'key_works' | 'key_rejected' | 'connection_removed'`
  - `farm.openFarmNotifications(kind: NotificationKind): FarmNotification[]` (open, `printerId` null)
  - `farm.announce(kind, reason, audience, { name?: string, detail? })`: `name` sets `printerName` for a farm notification that names its own subject
  - `settingsManagers(deps: { accounts }): Promise<string[]>` in `packages/api/src/recipients.ts`

- [ ] **Step 1: Failing tests**: `routeOf('ai_key_expiring', 'c1', {printing:false}).shelf === 'log'` and the same for `ai_key_rejected`; in `farm.test.ts`: an announced `ai_key_rejected` with `name: 'Haiku (Anthropic)'` is stored with that `printerName` and `printerId` null, shows in `openFarmNotifications('ai_key_rejected')`, survives `settleRemoved()`, and `closeAbout('ai_key_rejected', null, 'key_works', n => n.reason === 'c1')` closes it.
- [ ] **Step 2: Run** those files: FAIL.
- [ ] **Step 3: Implement**; `settleRemoved` leaves farm notifications of `printers_unreachable`, `ai_key_expiring`, `ai_key_rejected` alone; `settingsManagers` filters viewers by `settings.manage`. Any `Record<NotificationKind, …>` the typecheck flags gets the two kinds (LOG kinds: no chat text).
- [ ] **Step 4: Run** the tests and `pnpm --filter @plastic-barrel/core typecheck`, `pnpm --filter @plastic-barrel/api typecheck`: PASS.
- [ ] **Step 5: Commit** `feat(core): notifications for AI keys`.

### Task 3: Storage and a rejected key from the provider

**Files:**
- Create: `packages/db/src/migrations/0157-ai-key-expiry.ts`
- Modify: `packages/db/src/database.ts`, `packages/db/src/ai-connections.ts`, `packages/adapter-ai/src/failures.ts`, `docs/schema.md`
- Test: `packages/db/src/ai-connections.test.ts`, `packages/adapter-ai/src/providers.test.ts`

**Interfaces:**
- Produces on `AiConnection`: `keyValidUntil: string | null`, `keyRejectedAt: Date | null`; `NewAiConnection.keyValidUntil?: string | null`; `AiConnectionChange.keyValidUntil?: string | null`
- `repo.markChecked(id, at)` also clears `key_rejected_at`; `repo.markRejected(id: string, at: Date): Promise<void>` sets it only when null
- `repo.update`: a new `key` without `keyValidUntil` clears the date and `key_rejected_at`; `key: null` clears both
- `failureForStatus(401|403) === 'key_rejected'`

- [ ] **Step 1: Failing tests**: create with `keyValidUntil: '2027-03-21'` reads back that string; `markRejected` twice keeps the first time; `markChecked` clears it; update with a new key and no date clears the date; update with a new key and a date keeps the new date; `failureForStatus(401)` and `(403)` are `key_rejected`, `(400)` stays `refused`.
- [ ] **Step 2: Run** (needs `pnpm db:up`): FAIL.
- [ ] **Step 3: Implement**; columns `key_valid_until date` (read as `YYYY-MM-DD` text, cast in the select) and `key_rejected_at timestamptz`, both described.
- [ ] **Step 4: Run** the tests, `pnpm docs:schema`: PASS.
- [ ] **Step 5: Commit** `feat(db): key dates and rejections on AI connections`.

### Task 4: The watch on the server and the API

**Files:**
- Create: `packages/api/src/ai-key-watch.ts`, `packages/api/src/ai-key-watch.test.ts`
- Modify: `packages/api/src/routes/ai-connections.ts`, `packages/api/src/app.ts`, `packages/sdk/openapi.json` and types (`pnpm api:generate`)
- Test: `packages/api/src/routes/ai-connections.test.ts`

**Interfaces:**
- Consumes: Task 1 rules, Task 2 farm methods, Task 3 repository.
- Produces: `class AiKeyWatch` with
  - `constructor(deps: { connections: Pick<AiConnectionRepository,'list'|'uses'|'config'|'markChecked'|'markRejected'>; farm: Pick<FarmRuntime,'announce'|'closeAbout'|'openFarmNotifications'>; people: () => Promise<string[]>; probe: (config) => Promise<void>; clock: Clock; zone: () => Promise<string>; checkMs?: number; onError: (error: unknown, tap: string) => void })`
  - `start()`, `stop()`, `pass(): Promise<void>`
  - `recordCheck(id: string, outcome: { ok: true } | { ok: false; failure: TextModelFailure }): Promise<void>`
  - `keyChanged(id: string): Promise<void>` (closes both kinds `key_replaced`, then `pass()`), `removed(id: string): Promise<void>` (`connection_removed`)
- API: connection JSON gains `keyValidUntil`, `keyRejectedAt`; POST and PATCH accept `keyValidUntil` (`format: 'date'`, nullable); `/check` calls `recordCheck`; PATCH with `key` or `keyValidUntil` calls `keyChanged`; DELETE and a PATCH with `key: null` call `removed`.

- [ ] **Step 1: Failing tests** (fake farm, fake clock, fake probe): month reminder raised once over two passes; week renews it (`reminded_again`) even with a fresh `AiKeyWatch` (restart); a past date raises one; a keyless or dateless connection raises nothing; a picked connection is probed once in 24 h, an unpicked one never; a 401-like failure (`key_rejected`) calls `markRejected` and raises `ai_key_rejected` once with `detail` `'<day of first failure> colour_suggestions'` and closes an open expiring one (`key_rejected`); `unreachable` changes nothing; a later success closes it (`key_works`); `keyChanged` closes both (`key_replaced`); `removed` closes both (`connection_removed`); recipients are `people()`, `toGroupChats` and `toPrivateChats` false. Route test: PATCH with a key and `keyValidUntil: '2027-03-21'` answers it back; GET never carries the key.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/api/src/ai-key-watch.test.ts packages/api/src/routes/ai-connections.test.ts`: FAIL.
- [ ] **Step 3: Implement**; wire in `app.ts` next to `startNowRepeats`, hourly (`checkMs` 3 600 000), `probe` = `checkConnection` with the route's time limit, `people` = `settingsManagers(deps)`.
- [ ] **Step 4: Run** the tests, `pnpm api:generate`, api typecheck: PASS.
- [ ] **Step 5: Commit** `feat(api): remind of AI keys and check them daily`.

### Task 5: The card, Replace key and the notifications in the web app

**Files:**
- Modify: `packages/web/src/features/settings/AiConnections.tsx`, `packages/web/src/features/settings/aiFailureText.ts`, `packages/web/src/features/notifications/kinds.tsx`, `packages/web/src/features/notifications/NotificationsView.tsx`, `packages/web/src/i18n/locales/*/messages.po`
- Test: `packages/web/src/features/settings/AiConnections.test.tsx`, `packages/web/src/features/notifications/Notifications.test.tsx`

**Interfaces:**
- Consumes: Task 4 API fields.

- [ ] **Step 1: Failing tests**: a card with `keyValidUntil` 60 days ahead says "key valid until"; 26 days ahead says "key expires in 26 days" in the amber class; `keyRejectedAt` says "key does not work since" in the red class; **Replace key** sends PATCH `{ key, keyValidUntil }` then POST check; the Add dialog sends `keyValidUntil`; a notification `ai_key_expiring` with `detail '2027-03-21 colour_suggestions'` reads "The key expires on 21 Mar 2027. Colour suggestions use it." under the subject "Haiku (Anthropic)" and links to `/settings?tab=external-services&section=ai`; failure `key_rejected` reads "the provider rejected the key".
- [ ] **Step 2: Run** them: FAIL.
- [ ] **Step 3: Implement** with `DateField` or the date input the app already uses; follow `docs/design/style-guide.md`; then `pnpm i18n:extract` and translate the new Ukrainian messages («ви», catalog terms).
- [ ] **Step 4: Run** the tests, web typecheck, `pnpm i18n:check`, `pnpm colours:check`: PASS.
- [ ] **Step 5: Commit** `feat(web): AI key dates, Replace key and key notices`.

### Task 6: User documentation

**Files:**
- Modify: `docs/user/en/getting-started/ai-connections.md`, `docs/user/uk/getting-started/ai-connections.md`, `tools/doc-screenshots/` seed for the shot if it needs a date, `docs/user/screenshots/*/ai-connections.png`

- [ ] **Step 1:** Section "When a key expires" in English: the date field, the reminders, the daily check, **Replace key**, who sees them; failure list split into "rejected the key" and "refused the request".
- [ ] **Step 2:** The same in Ukrainian; `pnpm docs:user --stamp docs/user/uk/getting-started/ai-connections.md`.
- [ ] **Step 3:** `pnpm docs:screenshots --only ai-connections`; `pnpm docs:user --check`: PASS.
- [ ] **Step 4: Commit** `docs: AI key expiry in the user docs`.
