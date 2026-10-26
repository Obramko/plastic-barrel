# M1.4 Web UI prototype Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A working web UI the owner can click through against the real server and simulated printers: sign in, see the farm live, act on printers, read notifications, manage access and link Telegram.

**Architecture:** A new `@plastic-barrel/web` package, a React single-page app built with Vite and served by the Fastify server. It talks only to the public API through `@plastic-barrel/sdk` and follows `GET /api/events` over WebSocket to keep the TanStack Query cache live. The look follows the mockups v2 canvas: our own tokens in the "Instrument" direction (ADR 0010).

**Tech Stack:** React 19, Vite, React Aria Components, Tailwind CSS v4, TanStack Router and Query, Lingui (ICU), `@carbon/icons-react`, Geist and Geist Mono (OFL) from `@fontsource`, vitest with Testing Library.

**Spec:** `docs/superpowers/specs/2026-10-25-farm-manager-design.md` (2.1.8, 4.1, 4.8, 6, 7.4-7.8, 11.1), ADR 0006, ADR 0010.

## Global Constraints

- All earlier constraints apply: Node 24, pnpm, exact dependency versions, Biome, TypeScript 7 with `erasableSyntaxOnly`, tests first, no real products or names (cats and cat toys), AI disclosure in commits.
- Before any UI step, follow the `better-design` skill: UI and UX principles before, `get-review-rules` after; fix critical and serious findings. Never copy Better Design kits or component code (ADR 0010).
- Visual reference: `.local-data/mockups-v2/*.dc.html` (local, not in git). Take tokens (colors, shadows, radii, type sizes) from their `.pb{…}` CSS variables into `packages/web/src/styles/tokens.css` as a Tailwind v4 `@theme`; remove the default Tailwind palette (`--color-*: initial`).
- Behaviour and accessibility come from React Aria Components. Touch targets at least 44 px on the phone layout.
- Every user-visible string goes through Lingui with an English and a Ukrainian message; `pnpm i18n:check` fails when a `uk` message is missing and runs in `pnpm check`. No Russian.
- Domain code never reads the system time: the web app takes `systemClock` from `@plastic-barrel/core` (the Biome rule covers `packages/web/src`).
- The UI uses only public API routes. No new private endpoints.
- M1 scope only. No plate-cleared button, queues or plates (M2).

## Review Focus

1. The event stream drops or the session expires: the UI shows it is offline or signed out, reconnects, and does not show stale state as live.
2. A user without a permission (viewer) never sees controls they cannot use, and a 403 never leaves the UI in a broken state.
3. Unknown states and missing data (no ETA, printer offline, no grid position, empty farm) render sensibly.
4. The phone layout at 390 px: no horizontal scroll, the next-visit block and "Checked, ready to run" are reachable with one thumb.
5. Ukrainian plural forms are right (1 принтер, 2 принтери, 5 принтерів).

---

### Task 1: Next visit in the core

**Files:** `packages/core/src/visit.ts`, `packages/core/src/visit.test.ts`, export from `packages/core/src/index.ts`.

`nextVisits(views: PrinterView[], now: Date, { toleranceS }): VisitPlan` with `VisitPlan = { next: Visit | null; after: Visit | null }` and `Visit = { at: Date; printers: { printer; readyAt }[] }`. A printer is ready now when it needs a check, waits for its plate to be cleared or is paused; a printing printer is ready at `now + remainingS` (no estimate: left out). A visit takes the first ready printer and every printer ready within `toleranceS` after it, and is due when the last of them is ready, so nobody leaves two minutes before a print ends and no printer waits longer than the tolerance. Default tolerance 20 minutes (spec 4.3.4).

Owner's ruling (2026-10-26): the visit must account for the spread of finishing times, and the logic lives in the backend because bots and the scheduler will use it too.

- [x] Tests and implementation, commit `feat(core): group printer finishes into the next visit`.

### Task 1b: Visit in the API

**Files:** `packages/api/src/routes/visit.ts` (+ test), `packages/api/src/events.ts`, `packages/api/src/config.ts`, `docs/api/events.md`.

`GET /api/visit` (`printers.view`) returns the plan for the current views with the server clock and the configured tolerance (`PB_VISIT_TOLERANCE_MIN`, default 20, 0-240), dates as ISO strings and printers as `{ id, name, readyAt }`. The event stream sends `{ type: 'visit', visit }` to clients with `printers.view` when the plan changes (compare ids and minute-rounded times), at most once per throttle window. The web app shows this and never computes it.

- [x] Tests: the route returns grouped printers; a viewer without `printers.view` gets 403; the stream sends a `visit` message after a printer update that changes the plan.
- [x] Implement, regenerate the SDK, `pnpm check`, commit `feat(api): serve the next visit`.

### Task 2: Web package, shell and sign-in

**Files:** `packages/web/**` (Vite config, `index.html`, `src/main.tsx`, `src/app/`, `src/styles/tokens.css`, `src/i18n/`, `lingui.config.ts`), `packages/api/src/static.ts` (+ test), root scripts `dev:web`, `i18n:extract`, `i18n:check`, `build:web`; `pnpm check` runs `i18n:check`.

- Fastify serves `packages/web/dist` (or `PB_WEB_DIST`) with `@fastify/static`: assets with `config.permission: null`, and an SPA fallback that returns `index.html` for `GET` requests outside `/api`. API 404s stay JSON.
- `pnpm dev:web`: Vite dev server on 5173, proxying `/api` (including the WebSocket) to `http://127.0.0.1:18080`.
- App shell from the mockups: sidebar on desktop, bottom navigation below 760 px; language switch EN/УК (remembered in `localStorage`, default from the browser); account and sign out.
- Sign-in page (`POST /api/auth/login`), `GET /api/auth/me` decides between the app and the sign-in page; a 401 anywhere returns to sign-in.
- Live data: one `useEvents()` hook opens `/api/events`, writes `printer` messages into the `['printers']` query and invalidates `['notifications']` on a `notification` message; reconnects with backoff and exposes `live | reconnecting | offline` for the header.

- [ ] Tests (vitest, jsdom): static serving (asset, SPA fallback, `/api/unknown` stays JSON 404); the events reducer merges a printer update into the list; sign-in shows an error for a wrong password.
- [ ] Implement, `pnpm check`, commit `feat(web): add the web app shell and sign-in`.

### Task 3: Farm overview

**Files:** `packages/web/src/features/farm/*`.

Overview from `Main.dc.html` / `MainUk.dc.html` / `Phone.dc.html`: header with live status; next-visit panel from `GET /api/visit` and `visit` events (Task 1b); state summary chips; tag filter; shelf grid by `grid` (rows A, B, C…; printers without a position in a list below); printer tiles with state, progress, ETA (clock time and "in N min"), file, mode, needs-check reason; selecting tiles that need a check and "Confirm checked (N)" (`POST /api/printers/needs-check/clear`); "Add printer" dialog for `printers.manage` (name, Moonraker URL, API key, tags, shelf position). Phone: "Waiting for you" list with a full-width "Checked, ready to run" and a "Printing" list.

- [ ] Tests: tile rendering for each state; bulk confirm sends the selected ids; controls hidden without `printers.operate` / `printers.manage`; uk plural for the waiting count.
- [ ] Implement, `pnpm check`, commit `feat(web): show the farm overview`.

### Task 4: Printer page and notifications

**Files:** `packages/web/src/features/printer/*`, `packages/web/src/features/notifications/*`.

Printer page from `Printer.dc.html`: state, needs-check panel with "Checked, ready to run", mode switch (`PUT /api/printers/{id}/mode`; leaving out of service shows that a check will be needed), heaters with temperature, target and power, current or last job, details, edit and delete for `printers.manage`. Camera: a placeholder panel ("Camera in a later version"), since M1 has no camera API. Notifications from `Notifications.dc.html`: list, unread filter, mark read, badge count in the navigation.

- [ ] Tests: mode change calls the API and shows the new mode; mark read updates the badge.
- [ ] Implement, `pnpm check`, commit `feat(web): add the printer page and notifications`.

### Task 5: Access and account

**Files:** `packages/web/src/features/access/*`, `packages/web/src/features/account/*`.

Access from `Access.dc.html` (`users.manage`, `roles.manage`): users table, add user, edit roles; roles and permissions matrix with restricted permissions locked as the API enforces them; API errors (last admin) shown inline. Account from `Account.dc.html`: Telegram link code with expiry and copy, linked chats with unlink; access tokens with create (shown once, copy), revoke.

- [ ] Tests: the last-admin 400 is shown, not swallowed; a new token is shown once and gone after closing.
- [ ] Implement, `pnpm check`, commit `feat(web): manage access, tokens and Telegram links`.

### Task 6: Run it

Run `pnpm dev:sim`, `pnpm dev:server` (with the built app) and click through every screen in Chrome at desktop and phone width, in both languages. Fix what is broken. Write the run guide in `CONTRIBUTING.md`. Final review, PR.
