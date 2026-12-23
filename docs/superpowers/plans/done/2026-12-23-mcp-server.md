# AI clients read the farm over MCP: plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan
> task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a person connects Claude or another MCP client to their farm with a button or a token, and it reads
the parts of the farm they ticked.

**Architecture:** the server answers `POST /mcp` through the official SDK, statelessly. The tools reuse the fact
collector behind the bot and **Help**, with a filter for the parts a person left out. The farm is its own OAuth
authorization server; the page that asks belongs to the web app.

**Tech stack:** what the repository has, plus `@modelcontextprotocol/server` 2.6 in `packages/api` and
`@modelcontextprotocol/client` 2.6 there for tests.

**Spec:** `docs/superpowers/specs/2026-12-23-mcp-server-design.md`

## Global constraints

- Reading only. Every tool carries `readOnlyHint: true`.
- Parts: `printers`, `production`, `orders`, `customers`, `people`, `stock`. `customers` needs `orders`.
- The answers of the bot and **Help** do not change: their tests pass untouched.
- Setting `aiClientsFeature`, default `off`. Permission `ai.connect`, by default `admin` and `manager`, never a kiosk.
- A result is at most 12 000 characters. A call has 10 s. 60 calls a minute and 2 at a time per connection.
- Code 60 s; access token 1 h; refresh token 90 days unused; second use allowed within 60 s.
- `/mcp` body 256 KB; client document 32 KB, 5 s, port 443, public addresses, no redirects, cached at most a day.
- Logs never hold arguments, results, codes or tokens. Tokens are stored as SHA-256 hashes (`hashToken`).
- Domain code takes a `Clock`. Fixtures are cats and cat toys. No Russian.
- Tests one file at a time: `PB_TEST_QUEUE=off nice -n 19 pnpm exec vitest run --maxWorkers=1 <file>`. The
  coordinator starts the full check.
- Look up the SDK in context7 before writing against it.

## Review focus

1. A person leaves for Google to sign in while connecting: they come back to `/authorize` with its whole query.
   Task 7.
2. The server restarts, or a minute passes, between **Allow** and the code's trade: the client gets `invalid_grant`,
   no connection is left behind and connecting again works. Task 5.
3. A login that is an ordinary word ("day") or holds characters of a regular expression, with `people` left out: it
   goes from notes and nothing else of the text breaks. Task 2.
4. Two printers whose names differ only in case, or a printer named like an instruction: `describe_printer` prefers
   the exact name, and a name never becomes part of the server's own instructions. Task 3.
5. A farm of 60 printers and 200 spools: every tool stays within 12 000 characters and says what it left out.
   Task 3.

## Files

| File | Holds |
|---|---|
| `core/src/questions/parts.ts` | `AccessPart`, `ACCESS_PARTS`, `offeredParts`, `shownParts`, `PART_TOPICS` |
| `core/src/questions/facts/*.ts` | the texts, now with `hides` and `note` in `FactContext` |
| `api/src/questions/facts.ts`, `subject.ts` | customers, plate names of next starts, parts left out |
| `db/src/migrations/0172-ai-clients.ts`, `db/src/ai-clients.ts` | the two tables, `AiClientRepository` |
| `api/src/ai-clients/tools.ts` | the nine tools and `FarmTools` |
| `api/src/ai-clients/pace.ts` | `CallPace`: calls a minute and at a time |
| `api/src/ai-clients/access.ts` | `AiClientAccess`: from a bearer token to a person and parts |
| `api/src/ai-clients/client-document.ts` | reading a client's metadata document safely |
| `api/src/ai-clients/sign-in.ts` | `ClientSignIn`: requests, codes, the trade |
| `api/src/routes/mcp.ts`, `oauth.ts`, `ai-clients.ts` | the endpoint, the public OAuth addresses, the app's routes |
| `web/src/features/aiClients/` | `AiClientsPanel`, `CreateTokenDialog`, `PartTicks`, `AuthorizeView`, `queries.ts` |
| `web/src/pages/AuthorizePage.tsx` | the page `/authorize` |

## Tasks

### Task 1: parts, and texts that leave them out

**Files:** create `packages/core/src/questions/parts.ts`; modify `questions/index.ts`, `facts/common.ts`,
`printers.ts`, `queues.ts`, `orders.ts`, `history.ts`; tests `parts.test.ts`, `facts/facts.test.ts`.

**Produces:**

```ts
export type AccessPart = 'printers' | 'production' | 'orders' | 'customers' | 'people' | 'stock';
export const ACCESS_PARTS: readonly AccessPart[];
export const PART_TOPICS: Record<AccessPart, readonly FarmTopic[]>; // customers: ['orders']
export function offeredParts(topics: readonly FarmTopic[]): AccessPart[];
/** The chosen parts that are still offered; `customers` falls with `orders`. */
export function shownParts(chosen: readonly string[], offered: readonly AccessPart[]): AccessPart[];
// FactContext gains:
hides?: ReadonlySet<AccessPart>;      // unset: nothing is hidden
note?: (words: string) => string;     // cleans free notes; unset: as written
// PrintersInput.next[] gains `plateName?: string | null`; OrdersInput gains
// `customerNames?: ReadonlyMap<string, string>` and orders[] `customerId?: string | null`
```

- [ ] **Step 1:** failing tests in `parts.test.ts`: `offeredParts(['queues'])` is `['production']`;
  `shownParts(['customers', 'stock', 'cats'], ACCESS_PARTS)` is `['stock']`; the order is that of `ACCESS_PARTS`.
- [ ] **Step 2:** failing tests in `facts.test.ts`, one per row of the spec's table "Left out". The fixture is a farm
  where the login `whiskers` stands in: the start of a running print, the mode change, the clearing hold, manual mode,
  a queue condition, the start and the clearing of an ended print, and the sentence of a next start.
  - `people` hidden: no text contains `whiskers`; the print reads `started by a person`; the next start reads
    `next: "Wand handles x10"` with no time; a decision that starts nothing adds nothing.
  - `production` hidden: the printers text has no `next:`.
  - `orders` hidden: the queue row has no `for order`.
  - `stock` hidden: the printers text has neither `loaded` nor `left`; a pause still reads `the filament ran out`.
  - `customerNames` given: `for customer "Mittens Ltd"`; hidden or absent: no such words.
  - `note` runs over the notes of the hold, a block and a repair, and over nothing else.
  - Nothing hidden: each text equals today's (the existing assertions stay).
- [ ] **Step 3:** run both files, see them fail; implement; see them pass. Queue conditions without `people` use a map
  that names nobody, so they read `only someone`.
- [ ] **Step 4:** `pnpm --filter @plastic-barrel/core typecheck`; commit
  `feat: leave chosen parts out of the farm's facts`.

### Task 2: the collector serves an AI client

**Files:** modify `packages/api/src/questions/facts.ts`, `subject.ts`; tests `facts.test.ts`, `subject.test.ts`.

**Consumes:** Task 1. **Produces:**

```ts
// facts.ts: FactsFor gains `customers?: boolean` (names them; the bot and Help leave it out)
export function topicFacts(deps: FactsDeps, to: FactsFor, topic: FarmTopic): Promise<string>; // throws when unread
// subject.ts
/** Cleans free notes: the farm's hosts, addresses, keys, and logins unless people are shown. */
export function noteCleaner(hosts: readonly string[], logins: readonly string[] | null): (words: string) => string;
```

- [ ] **Step 1:** failing tests:
  - `customers: true` as a person with `orders.view` gives the customer's name in the orders text; without the flag the
    text has no customer (the bot's case).
  - `hides` with `people`: `/api/presence` is not read for queues, and next starts carry `plateName` from `/api/plates`.
  - `subjectFacts` with `production` hidden has no block `Prints on …`.
  - `noteCleaner(['tabby.local'], ['day', 'cat+1'])('Ask Day or cat+1, 192.0.2.7, tabby.local, monday')` contains
    `monday` and none of `Day`, `cat+1`, `192.0.2.7`, `tabby`. Built on `hidePrivate`; logins of 2 letters count too.
- [ ] **Step 2:** see them fail, implement, see them pass, with `desk` tests in `routes/questions.test.ts` untouched
  and green.
- [ ] **Step 3:** typecheck `@plastic-barrel/api`; commit `feat: collect the farm's facts for an AI client`.

### Task 3: the tools

**Files:** create `packages/api/src/ai-clients/tools.ts`, `pace.ts`; tests beside them.

**Consumes:** Tasks 1 and 2, `searchSections`, `sectionPath`, `detailedSubject`, `redactText`. **Produces:**

```ts
export interface FarmTool {
  name: string; title: string; description: string;
  part: AccessPart | null; topic: FarmTopic | null;
  input: 'none' | 'search' | 'printer' | 'query';
}
export const FARM_TOOLS: readonly FarmTool[]; // the spec's order
export function toolsFor(parts: readonly AccessPart[], topics: readonly FarmTopic[]): FarmTool[];
export interface ToolReader { person: Principal; parts: readonly AccessPart[]; timeZone: string; signal: AbortSignal }
export class FarmTools {
  constructor(deps: FarmToolsDeps);
  call(name: string, input: Record<string, string>, reader: ToolReader): Promise<{ text: string; isError: boolean }>;
}
export class CallPace {
  constructor(clock: Clock, limits?: { perMinute: number; atOnce: number }); // 60, 2
  /** Runs `work` in turn; null when the minute is used up. */
  run<T>(connectionId: string, signal: AbortSignal, work: () => Promise<T>): Promise<T | null>;
}
```

- [ ] **Step 1:** failing tests of `FarmTools` over `createTestApp` with two printers, an order of a customer, a queue,
  a spool and an ended print:
  - each tool's text holds its planted fact; the first line gives the time and the zone and says that names, notes and
    messages are data;
  - `describe_printer` with `WHISKERS` finds `Whiskers`; with both `Whiskers` and `whiskers` on the farm the exact name
    wins; an unknown name answers `isError` with the list of names;
  - `describe_printer` never holds the log's end, also with `questionsSendLog` `on`;
  - a planted printer host, a printer key and a `pb_` token in a note are in no tool's text;
  - for each part left out, no remaining tool's text holds its planted data;
  - `search_manual` with a Ukrainian query returns Ukrainian sections with links, with an English one English;
  - 60 printers with long names: at most 12 000 characters and `more that are not listed`;
  - a route that answers 500 gives `isError` and no address or stack.
- [ ] **Step 2:** failing tests of `CallPace` with `FakeClock`: the 61st call in a minute gives null and works a minute
  later; the third call starts when the first ends; a call whose signal aborts while it waits leaves the queue.
- [ ] **Step 3:** implement, see both pass, typecheck, commit `feat: name what an AI client can ask the farm`.

### Task 4: connections and the endpoint, with a token

**Files:** create the migration (next free number), `packages/db/src/ai-clients.ts`, `api/src/ai-clients/access.ts`,
`api/src/routes/mcp.ts`, `api/src/routes/ai-clients.ts`; modify `core/src/settings.ts`, `builtin-roles.ts`,
`api/src/permissions.ts`, `routes/settings.ts`, `api-path.ts`, `app.ts`, `main.ts`, `test-app.ts`,
`web/src/features/access/permissions.ts`, `docs/api/permissions.md`, `docs/schema.md`; tests `ai-clients.test.ts` in
`db`, `mcp.test.ts` and `ai-clients.test.ts` in `api/src/routes`.

**Produces:**

```ts
export interface AiClientConnection {
  id: string; userId: string; kind: 'oauth' | 'token'; name: string;
  clientId: string | null; returnHost: string | null; parts: string[];
  createdAt: Date; lastUsedAt: Date | null;
}
export interface NewClientToken { hash: string; kind: 'access' | 'refresh' | 'static'; expiresAt: Date | null }
export class AiClientRepository {
  /** `replaces`: deletes the person's other connections of the same client first, in one transaction. */
  create(input: Omit<AiClientConnection, 'id' | 'createdAt' | 'lastUsedAt'>, tokens: NewClientToken[], now: Date,
    replaces: boolean): Promise<AiClientConnection>;
  /** The connection of an access or static token that has not expired. */
  findByToken(hash: string, now: Date): Promise<AiClientConnection | null>;
  /** Uses a refresh token under a row lock. `reused` has deleted the connection. */
  refresh(hash: string, clientId: string, tokens: NewClientToken[], now: Date, graceMs: number):
    Promise<'refreshed' | 'reused' | 'unknown'>;
  list(userId: string): Promise<AiClientConnection[]>;
  delete(userId: string, id: string): Promise<boolean>;
  drop(id: string): Promise<void>;
  touch(id: string, now: Date): Promise<void>;
  pruneTokens(now: Date): Promise<number>;
}
// access.ts
export class AiClientAccess {
  of(bearer: string): Promise<{ connection: AiClientConnection; person: Principal; parts: AccessPart[] } | null>;
}
```

Routes, all under `ai.connect`, tag `ai-clients`: `GET /api/ai-clients` answers
`{ address: string; reachable: boolean; parts: AccessPart[]; connections: … }`; `POST /api/ai-clients/tokens`
`{ name, parts }` answers 201 with `token` once; `DELETE /api/ai-clients/:id` answers 204. Writing takes a session:
an API token gets 403 `session_required`. With the feature off each answers 404 `feature_off`.

- [ ] **Step 1:** failing repository tests: create, find, expiry; `refresh` twice within 60 s gives `refreshed` both
  times and every access token given out works; a use after 61 s, also after two more refreshes, gives `reused` and the
  connection is gone; a wrong `clientId` is `unknown`; `replaces` deletes only the same person's and client's; deleting
  the user deletes all; `pruneTokens` leaves live ones.
- [ ] **Step 2:** migration with `describeTable` for both tables, repository, `pnpm docs:schema`. Pass.
- [ ] **Step 3:** failing tests of `/mcp` with `Client` and `StreamableHTTPClientTransport` from the SDK against the app
  listening on a free port, with a static token: `listTools` equals `toolsFor(...)` in order, each with
  `readOnlyHint`; `callTool('list_printers')` names Whiskers; the same through a client of the older protocol
  revision. With raw requests: no token 401 with `WWW-Authenticate: Bearer`; an API token 401; a session cookie 401;
  an MCP token on `/api/printers` 401; foreign `Origin` 403; `GET` and `DELETE` 405; 257 KB 413; feature off 404;
  person blocked, or `ai.connect` taken away between two calls, 401; `orders.view` taken away: `list_orders` gone.
- [ ] **Step 4:** failing tests of the routes above, and that the server log of a call has person, client, tool,
  duration and outcome and not the planted search word.
- [ ] **Step 5:** implement. `routes/mcp.ts` hands the SDK's handler a web `Request` built from Fastify's parsed body and
  sends its `Response` back, with `cache-control: no-store`. `isApiPath` also answers true for `/mcp`, `/oauth/` and
  `/.well-known/`. The person's `Principal` has their own permissions, `via: 'token'`, `kiosk: null`. The prune runs
  daily beside the delivery log's. Update the counts and lists in the permission, role and settings tests.
- [ ] **Step 6:** all pass; `pnpm api:generate`; typecheck `core`, `db`, `api`, `sdk`; commit
  `feat: answer AI clients over MCP with a token`.

### Task 5: signing a client in

**Files:** create `api/src/ai-clients/client-document.ts`, `sign-in.ts`, `api/src/routes/oauth.ts`; modify
`routes/ai-clients.ts`, `routes/mcp.ts`, `app.ts`, `test-app.ts`; tests beside them.

**Produces:**

```ts
export interface ClientDocument { clientId: string; name: string; redirectUris: string[] }
export function isPublicAddress(address: string): boolean; // net.BlockList over the IANA special ranges, v4 and v6
export function matchesReturn(registered: readonly string[], asked: string): boolean;
export class ClientDocuments {
  constructor(deps: { clock: Clock; fetchJson?: FetchJson }); // tests pass fetchJson
  read(clientId: string): Promise<ClientDocument | null>;
}
/** The origin clients sign in at, or null: https without a path, or http on localhost and 127.0.0.1. */
export function signInOrigin(publicUrl: string): string | null;
export class ClientSignIn {
  check(params: AuthorizeParams): Promise<
    | { kind: 'ask'; client: { name: string; host: string; returnHost: string; local: boolean } }
    | { kind: 'page_error'; code: 'client_unreadable' | 'return_mismatch' }
    | { kind: 'client_error'; redirectTo: string }>;
  answer(params: AuthorizeParams, person: Principal, parts: AccessPart[] | null): Promise<{ redirectTo: string }>;
  trade(form: Record<string, string>): Promise<
    | { ok: true; accessToken: string; refreshToken: string; expiresIn: 3600 }
    | { ok: false; error: 'invalid_grant' | 'invalid_request' | 'unsupported_grant_type' | 'invalid_client' }>;
}
```

- [ ] **Step 1:** failing unit tests. `isPublicAddress` refuses `127.0.0.1`, `10.0.0.1`, `100.64.0.1`, `169.254.1.1`,
  `192.168.1.1`, `::1`, `fd00::1`, `fe80::1`, `::ffff:10.0.0.1` and accepts `2606:4700::1111` and `1.1.1.1`.
  `matchesReturn`: exact for `https`; any port for `localhost` and `127.0.0.1` with the same path; `cats://back` is
  refused also when registered. `ClientDocuments`: a `client_id` inside that differs from its address, more than
  32 KB, a redirect, a port other than 443, an address without a path, a fragment or credentials all give null; a
  second read within the cache time fetches nothing; a failure is not cached.
- [ ] **Step 2:** failing tests of the flow:
  - the SDK's client with an `OAuthClientProvider` whose client id is a document served by the fake `fetchJson`: 401,
    metadata, `/authorize` address, `POST /api/ai-clients/request` in a signed-in session, `finishAuth`, `listTools`;
  - with `customers` left out of the answer, `list_orders` names no customer;
  - wrong verifier, no `code_challenge`, `plain`, another `resource`, another `redirect_uri` at the trade, a code after
    61 s: the errors of RFC 6749, no connection in the list;
  - a code used twice: the second gets `invalid_grant` and the connection is gone;
  - a new `ClientSignIn` (a restart) refuses the old code with `invalid_grant`, and a fresh sign-in works;
  - `redirectTo` carries `code`, `state` and `iss`; **Cancel** (`parts: null`) carries `error=access_denied`;
  - a part the person was not offered is dropped; no part left answers 400 `no_parts`;
  - an API token, a kiosk and a person without `ai.connect` cannot call either request route;
  - connecting the web client again replaces its connection; a local client's stays;
  - both metadata addresses answer the fields the spec names; without a usable public address they answer 404 and the
    401 of `/mcp` has no `resource_metadata`; `POST /oauth/register` is 404;
  - a form with a repeated parameter gives `invalid_request`.
- [ ] **Step 3:** implement. `fetchJson` uses `node:https` with a `lookup` that returns only public addresses, and checks
  a literal address before the request, as `adapter-wled` does. The form parser is registered for `/oauth/token` only,
  16 KB. Codes live in a `Map` with the clock, at most 1000 at once. Used codes stay for 60 s more with the connection
  they made. Connecting and disconnecting write a log line.
- [ ] **Step 4:** pass, `pnpm api:generate`, typecheck, commit `feat: sign AI clients in with a button`.

### Task 6: the switch and the account tab

**Files:** modify `settings/FeaturesForm.tsx`, `accountTabs.ts`, `AccountView.tsx`; create
`features/aiClients/queries.ts`, `PartTicks.tsx`, `CreateTokenDialog.tsx`, `AiClientsPanel.tsx`; tests
`AiClients.test.tsx`, `Settings.test.tsx`.

**Produces:** `PartTicks({ offered, chosen, onChange })`; `partLabels(i18n)` with the names and lines of
`docs/design/mcp/3-consent-final.png`.

- [ ] **Step 1:** read `docs/design/style-guide.md`. Failing tests: the switch saves `aiClientsFeature` and its help names
  what clients can read; the tab is absent when the feature is off or `ai.connect` is missing; the panel shows the
  address, copies it, lists a connection as in `docs/design/mcp/2-account.png`; **Disconnect** asks first; without a
  public address it says that Claude on the web cannot reach the farm; the dialog starts with every tick on, unticking
  Orders unticks and disables Customers, and the token is shown once with a copy button.
- [ ] **Step 2:** implement, pass, `pnpm i18n:extract`, Ukrainian texts on «ви», `pnpm i18n:check`,
  `pnpm colours:check`, typecheck `web`; commit `feat: show and disconnect AI clients in the account`.

### Task 7: the page that asks

**Files:** create `AuthorizeView.tsx`, `pages/AuthorizePage.tsx`; modify `app/router.tsx`; test `Authorize.test.tsx`.

- [ ] **Step 1:** failing tests: the page shows the client's name, `claude.ai`, the login, every offered tick on, what it
  will not see; a different return host is named as well; a local client reads "a program on this computer that calls
  itself Claude Code"; **Allow** posts the ticked parts and opens `redirectTo` with `location.replace`; **Cancel** posts
  `null`; no tick disables **Allow**; with the feature off the page is
  the app's "not found"; the four cases of the spec's "Errors a person can meet"; signed out, the sign-in
  shows, and the return path remembered for Google is `/authorize` with its whole query.
- [ ] **Step 2:** implement, pass, catalogs, typecheck. Render at 375 px and 1280 px against the test server, light and
  dark if the app has both, and go through the style guide's Review section; fix what it finds.
- [ ] **Step 3:** commit `feat: ask before an AI client connects`.

### Task 8: documentation, a real client, the pull request

**Files:** create `docs/adr/0026-the-farm-signs-ai-clients-in.md` (next free number),
`docs/user/{en,uk}/getting-started/ai-clients.md`; modify the pages that describe Features, the account and roles,
`docs/architecture.md`, `docs/adr/README.md`, the main spec, `docs/api/permissions.md`, the shot list of
`docs:screenshots`.

- [ ] **Step 1:** the user page in both languages: turning it on, Claude on the web and phone, Claude Code
  (`claude mcp add --transport http`), a token, what leaves the farm, the two risks the spec names, a gate or proxy in
  front, disconnecting. Humanizer pass. `pnpm docs:user --stamp`, `--check`; screenshots with `--only`.
- [ ] **Step 2:** by hand: a development server with its own database and the simulator, and Claude Code connected to it
  once with the button and once with a token; ask what is printing. Remove the connection from Claude Code afterwards
  and stop the server and the simulator. Write in the pull request what was tried and that Claude on the web was not.
- [ ] **Step 3:** rebase on `origin/main`, renumber the migration and the ADR if taken, rerun the touched tests and
  typechecks, `pnpm lint`, move this plan to `plans/done/`, open one pull request.
