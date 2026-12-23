# AI clients read the farm over MCP: design

Approved by the owner on 2026-12-23. **[owner]** marks the owner's decisions, **[default]** the calls made
while writing this down.

## Why

The farm's bot and **Help** answer one question at a time with a small model. A person who already works in
Claude wants to ask there, and to have the farm's data next to the rest of their work: which orders will be
late and why, what one customer is still owed, how this week's failed prints compare.

MCP is the protocol such clients speak. The farm becomes an MCP server; the person's own AI client reads from
it. The other direction, the farm's AI using other programs, is backlog entry {12.4cb} of the main spec.

## Goals

- A person connects Claude to their farm by pasting one address and pressing **Allow** on a page of the farm.
  No token to copy. **[owner]**
- It works on Claude's free plan. **[owner]**
- That page says what the client will see. Everything is ticked, and the person can untick parts. **[owner]**
- A client that cannot sign in through a browser, or a farm without a public address, connects with a token.
  **[owner]**
- The client sees at most what the person sees in the app, and loses it when the person does.

## Non-goals

- Changing anything. The first version only reads. **[owner]** Actions come later from the list that the design
  of commands in the bot defines, with that design's confirmation.
- Camera pictures, printer logs, prints older than seven days, archived orders. **[default]**
- MCP resources, prompts, sampling and notifications. Clients support tools best, and the farm needs no more.

It would be a failure if a password, a key or a printer's address left through this, or if a client saw a part
the person had unticked.

## Approaches

| | How | For | Against |
|---|---|---|---|
| **A** | The farm's server answers MCP itself and signs clients in itself | one address, nothing more to run on a Raspberry Pi, reads run through the routes with the person's permissions | the server gets OAuth endpoints to look after |
| B | A separate process on the public API, as the bots are | the server stays as it is | another container and path; it would need tokens for every person, and OAuth would still be the server's work |
| C | A small program on the person's computer that calls the API | works in a home network with no public address | nothing for claude.ai and phones; every person installs it |

A is chosen. For signing in, the owner first took tokens alone and then asked for OAuth as well, because
pressing a button is easier than pasting a token. **[owner]**

## What a person does

### Turning it on

**AI clients** is an optional feature in Farm settings > General > Features, off by default. **[default]** The
farm's data goes to a company outside, and the feature opens addresses that answer without a session. While it
is off, the server's addresses of this design answer 404, `/authorize` shows the app's "not found" page, and
nothing in the app mentions the feature. Turning it off cuts every client at once; the connections stay and work
again when it is turned on. The text beside the switch says what clients can read.

Connecting needs the new permission `ai.connect`. It lets a person send what they see at the farm, customers
included, to an AI company of their choice, so it stands on its own. `admin` and `manager` get it by default;
the owner of a farm can give it to others. No kiosk holds it. **[default]**

### Connecting with a button

1. The person copies the address `https://farm.example/mcp` from their account page and adds it in Claude as
   a custom connector.
2. Claude opens the farm. Whoever is not signed in signs in first, in any way the farm offers, and comes back
   to the same page.
3. The page asks **Connect Claude to the farm?** (`docs/design/mcp/1-consent.png`, variant Б **[owner]**, with the
   additions of `3-consent-final.png`):
   - right under the title, the host that asks, such as `claude.ai`. The name is the client's own claim and the host is
     what the farm checked. When the data returns to another host, the page names both;
   - "Allow only if you have just started connecting it yourself", since anyone can send a link to this page;
   - who the person is signed in as, and that the client can only look;
   - **Claude will see**: a tick for each part below, all on; a part the person may not see is not listed;
   - **It will not see**: passwords, keys, printer addresses and camera pictures;
   - that names of printers, plates and parts show in every part, and where to disconnect.
4. **Allow** returns to Claude, connected. **Cancel** returns there with a refusal. With every tick off,
   **Allow** is disabled.

A client on the person's own computer, such as Claude Code, returns to `localhost`. The page then says "a
program on this computer that calls itself Claude Code", since any program could use that name.

### Connecting with a token

**Create a token** on the same tab opens a dialog with a name and the same ticks. The token is shown once. It
opens `/mcp` and nothing else of the farm, and does not expire. The API tokens that exist today do not open
`/mcp`: nobody chose what an AI may see when those were made. **[default]**

### Looking after connections

A new account tab, **AI clients** («ШІ-клієнти»), holds the address with a copy button, a link to the user
documentation, and the person's connections: the client's name, its host or "token", what it sees, when it was
connected and last used, and **Disconnect** (`docs/design/mcp/2-account.png`).

Another choice of parts means connecting again. For a client on the web, the new connection replaces the person's
older one with the same client, so a narrower choice really narrows. Clients on a computer share one id between
computers, so there each connection stays until someone disconnects it. **[default]**

Creating a token and disconnecting need a signed-in session; an API token cannot do either.

When the farm has no public `https` address, the tab says that Claude on the web and on a phone cannot reach it,
and offers the token.

## What a client can see

| Part | What it covers | Routes that decide whether it is offered |
|---|---|---|
| `printers` | state, what prints and until when, why one stopped, what starts next | `/api/printers` |
| `production` | queues; prints of the last seven days | `/api/locations/:id/queues` or `/api/print-runs` |
| `orders` | active orders, progress, deadline, forecast | `/api/orders` |
| `customers` | whose order it is **[owner]** | `/api/orders`; needs `orders` ticked |
| `people` | logins; planned visits; who is at the farm and when | `/api/visits/forecast` |
| `stock` | spools and filament left; parts, products and plates | `/api/spools` or `/api/plates` |

A part is offered to whoever may read a route behind it, as `offeredTopics` decides today for the bot. The reads run
as that person, so a client gets no more than the app shows them. Who is at the farm needs only `printers.view`
today, and this design leaves that as it is.

A tick decides about the data its line describes, in every tool, or the page would not be true:

| Left out | What goes from the other parts |
|---|---|
| `printers` | the state of printers; their names stay where a print or a visit needs them |
| `production` | what a printer starts next, and the recent prints in `describe_printer` |
| `orders` | the order a queue's row belongs to |
| `customers` | the customer of an order. The order's own name stays as people wrote it |
| `people` | logins everywhere ("started by a person"), names of teams in the conditions of queues, planned visits, and the times that follow from them, such as when a plate will be cleared. The scheduler's sentence about the next start may hold both, so only the name of the next plate is left |
| `stock` | what filament a printer holds and how much is left. The scheduler's sentence may name it, so only the name of the next plate is left |

Names of printers, plates and parts stay, since the rest means nothing without them. The page says so.

### What never leaves

Passwords, tokens, keys, addresses of printers and cameras, email addresses, comments of spools and the end of a
printer's log. The facts are written from chosen fields, so these are not in them. The setting that lets the
farm's own AI read the log does not count here.

Free text needs more care: notes on holds, blocks and repairs, and the words of a printer. All of it passes through
`hidePrivate` with the hosts of the farm, which also takes out addresses, paths and keys. When `people` is left
out, a filter takes out logins as well. Every result then passes through `redactText`. A name or a password that someone wrote into a
note in words the farm does not know can still go out, and the user documentation says so.

## Tools

Few tools, each named for what it tells. All carry `readOnlyHint: true`.

| Tool | Tells | Arguments | Part |
|---|---|---|---|
| `list_printers` | every printer now, holds, blocks, what starts next | `search` | `printers` |
| `describe_printer` | one printer: its state, why it stopped and what to check, its recent prints | `printer` (name) | `printers` |
| `list_queues` | queues with rows, progress and forecast | `search` | `production` |
| `list_recent_prints` | prints of seven days with outcomes and rejects, totals by day | `search` | `production` |
| `list_orders` | active orders, made and left, deadline, forecast, customer | `search` | `orders` |
| `list_people` | planned visits, who is there today and tomorrow | none | `people` |
| `list_filament` | filaments and spools, totals | `search` | `stock` |
| `list_catalog` | parts, products, plates, yield and print time | `search` | `stock` |
| `search_manual` | sections of the user documentation with links | `query` | always |

- `tools/list` holds only the tools of the connection's parts, in this order. A tool is also left out when the
  person lacks its topic. The specification lets the list vary by authorization.
- `search` keeps the lines with those words when a list is too long. Under its first line a result has at most
  12 000 characters, about 4 000 tokens, and it says when something was left out.
- `describe_printer` takes a name in any case. An unknown name answers with the names there are.
- `search_manual` returns the sections of one language, chosen by the letters of the query.
- Results are English text, as the farm writes its facts today, with times in the person's time zone "today
  18:40 (in 2 h 10 min)". The client answers in the person's language. The first line gives the time and the zone.
- A tool that could not read something says so under its first line. One that failed or is over the limit answers with
  `isError` and a sentence, never with a stack or an address.

### Text that tries to instruct the model

Order names, notes and printer messages are written by people and machines, and any of them can say "ignore your
instructions". The server's `instructions` and the first line of each result say that names, notes and messages
are data. A model may still obey them. Two things limit the harm: through this server it can change nothing at
the farm, and it reads only the parts the person allowed. It could still misuse other connectors of the same
client, such as mail. The user documentation says this in plain words.

## One list for the bot, Help and MCP

The topics in `core/src/questions/topics.ts` and their texts are the farm's one list of facts. MCP adds no
second one. The collector takes two new choices, both off for the bot and **Help**, whose answers do not change:
whether customers are named, and which parts are left out.

| Side | Owns |
|---|---|
| this design | topics, their texts, the parts, the MCP transport and sign-in |
| the design of commands in the bot | typed actions: name, input, permission, preview, execution and confirmation |

When actions come to MCP they are a part of their own, with a tick that is off for existing connections. An MCP
client asks its person before a tool runs, but the farm cannot know that anyone read the question. An action from
MCP will therefore wait at the farm until a person confirms it in the app or the bot.

## Protocol

- One endpoint, `POST /mcp`, Streamable HTTP without sessions, built with `createMcpHandler` of
  `@modelcontextprotocol/server` 2.x. It serves the 2026-07-28 revision and older clients from the same tools.
  `GET` and `DELETE` answer 405.
- Only an `Authorization: Bearer` header signs in. A session cookie is ignored there. A request whose `Origin` is
  not the farm's own answers 403, as the specification asks.
- `/mcp`, `/oauth/` and `/.well-known/` count as API paths: they get the strict security headers, and an unknown
  address under them answers 404 instead of the web app.
- A request body is at most 256 KB.

### Signing a client in

The farm is its own OAuth 2.1 authorization server. It needs a public address in the farm settings that is
`https` and has no path; `http` on `localhost` or `127.0.0.1` also counts, for development. Without one, the metadata answers 404 and the 401 of `/mcp` names no metadata, so clients
fall back to the token.

| Address | What it does |
|---|---|
| `/.well-known/oauth-protected-resource/mcp` and the same without `/mcp` | names the resource `<public address>/mcp` and the farm as its authorization server |
| `/.well-known/oauth-authorization-server` | the endpoints, `S256`, `none`, `client_id_metadata_document_supported` |
| `/authorize` | the page of the web app that asks |
| `GET /api/ai-clients/request` | session only: checks the request's parameters, answers who asks and which parts to offer |
| `POST /api/ai-clients/request` | session only: the person's answer; returns the address to go back to |
| `POST /oauth/token` | trades a code or a refresh token |

- Clients name themselves with a Client ID Metadata Document: the client's id is an `https` address with its name
  and return addresses. Claude, Claude Code and ChatGPT support it. Open registration is deprecated in the
  specification and would let anyone write rows into the farm's database, so there is none. **[default]**
- The farm reads that document only for a signed-in person with `ai.connect`. It follows no redirect, connects
  only to public addresses on port 443 (checked on the address it connects to), waits 5 seconds and reads 32 KB. A
  document is kept by its cache headers, for ten minutes at least, so that the person's answer meets the client they
  were shown, and for a day at most.
- The return address must equal one in the document. For `localhost` and `127.0.0.1` the port is not compared.
  Until both the client and the return address are checked, an error is shown on the farm's page and nobody is
  redirected. After that the page still shows the error, and a button that names the host takes the person back with
  it. Nobody is sent on by the link alone: anyone can publish a client, and the farm must not be an open redirect.
- A return address is `https`, or `http` on `localhost` or `127.0.0.1`. Other schemes, which some editors use, are
  refused; such a client connects with a token.
- PKCE with `S256` is required. `resource`, when sent, must be the farm's. The answer carries `iss`.
- A code lives 60 seconds in memory and works once. The connection is made when the code is traded, so an abandoned
  sign-in leaves nothing in the list. A second use deletes the connection it made.
- An access token lives an hour. A refresh token is used once, gives a new pair, and dies after 90 days unused.
- A second use within 60 seconds of the first gives another pair, and both pairs work: a client may refresh twice at
  once or lose the answer on the way. A later second use means that someone copied the token, and deletes the
  connection with all its tokens. The farm keeps the hash of each used refresh token until its 90 days end, so it
  notices however many refreshes came between.
- Tokens are random, stored as SHA-256 hashes, and open `/mcp` only, never `/api`.
- Each request checks the person again: blocked, or without `ai.connect`, gives 401; parts shrink with the person's
  permissions.

ChatGPT should work too, since it signs in the same way. It is not a goal and is documented only if tried.

## Limits and the record

- A connection may call 60 tools a minute, and two at a time; a third waits. One call has 10 seconds. The counts
  live in memory. **[default]**
- `last_used_at` is written at most once a minute, as for API tokens.
- The server log gets a line for each call: person, client, tool, duration, and whether it worked. It never holds
  arguments or results. Connecting and disconnecting are logged as well, and so is a connection that ended because
  its code or refresh token was used twice.

## Data

Two tables. The farm backup carries them like other tables.

- `ai_client_connections`: `id`, `user_id` (deleted with the person), `kind` (`oauth` or `token`), `name`, `client_id`
  and `return_host` (null for a token), `parts`, `created_at`, `last_used_at`. The name keeps apart from
  `ai_connections`, the farm's own AI providers.
- `ai_client_tokens`: `hash`, `connection_id` (deleted with the connection), `kind` (`access`, `refresh` or `static`),
  `expires_at` (null for `static`), `used_at` (when a refresh token was used). Expired rows are deleted once a day.

## Where a farm runs

| Farm | Claude on the web, desktop and phone | Claude Code |
|---|---|---|
| public `https` address, also through a tunnel | button | button |
| sign-in gate in front of the farm | after the gate lets `/mcp`, `/oauth/` and `/.well-known/oauth-` through | the same |
| home network only | no: Claude calls from Anthropic's servers | token |

A Raspberry Pi runs it as part of the server. The bundled nginx passes these addresses already.

## Errors a person can meet

| Case | What they read |
|---|---|
| no `ai.connect` | the page says the account cannot connect AI clients and whom to ask |
| the client's document cannot be read or is wrong | "Claude could not be checked", with the host, and **Try again** |
| the return address does not match or has another scheme | the page says the request is not valid; there is no way on |
| a screen signed in as a kiosk | the same as without the permission |

## Tests

- The real client, `@modelcontextprotocol/client`, against the real server app with a test database and simulated
  printers: sign in with PKCE through a fake client document, list the tools, call each one; then the same with a
  token.
- For each part: untick it and check that no tool's text holds the data of its row in "What a client can see". The
  planted login stands in a queue's condition, a hold and its note, a repair and a finished print.
- Planted secrets (a printer's key and host, a camera address, an AI key, and an API token and an IP address in a note)
  appear in no result.
- Every OAuth refusal above, reuse of codes and refresh tokens (also after two more refreshes), two refreshes at
  once, private addresses behind a client's id, and a
  permission taken away between two calls.
- By hand before the hand-over: Claude Code against a development farm with the simulator. Claude on the web needs a
  farm on the internet, so it can only be tried after the deploy, on a free account.

## Documentation

One new page in `docs/user`, `getting-started/ai-clients.md`, in both languages: turning it on, Claude, Claude
Code, the token, what leaves the farm, the risk of instructions in data, disconnecting. An ADR records that the farm
is its own authorization server and why it takes no registrations. `docs/api/permissions.md`, the main spec and the
architecture overview follow.

## Left to the builder

File layout, names inside the code, how requests pass between Fastify and the SDK, the wording of tool descriptions.

## Sources

[MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/changelog),
[client registration](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration),
[Claude's requirements for connectors](https://claude.com/docs/connectors/building/authentication),
[adding a custom connector](https://claude.com/docs/connectors/custom/add-unlisted),
[ChatGPT developer mode](https://developers.openai.com/api/docs/guides/developer-mode), read on 2026-12-23.
