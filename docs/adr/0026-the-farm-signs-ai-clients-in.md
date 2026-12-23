# 0026. The farm signs AI clients in itself

Status: Accepted · Date: 2026-12-23 · Spec: AI clients over MCP design

## Context

A person connects their own AI client, such as Claude, to read the farm over MCP. The owner wants this to work by
pressing a button, on Claude's free plan. MCP signs clients in with OAuth 2.1, so something has to be the
authorization server: the farm itself, or an identity service beside it. A farm often runs on a Raspberry Pi and
already has accounts, sessions and permissions of its own.

A client also has to be known to the authorization server. MCP offers three ways: registering by hand, dynamic
registration, where anyone may write a client into the server, and a Client ID Metadata Document, where the
client's id is an `https` address that says who it is. The 2026-07-28 revision deprecates dynamic registration.

## Decision

- The farm's server is the authorization server and the MCP server at once. A person signs in as they always do and
  chooses on a page of the web app what the client sees.
- Clients name themselves with a metadata document only. The farm reads it for a signed-in person who may connect
  clients, from public addresses alone, and stores nothing until the sign-in is finished.
- The tokens are random, stored as hashes, and open `/mcp` only. The API tokens of extensions do not open `/mcp`.
- A token made by hand in the account covers farms without a public address and clients that cannot open a browser.
- The feature is off by default, and connecting a client needs a permission of its own, `ai.connect`.

## Consequences

The project maintains OAuth endpoints and their refusals: PKCE, single-use codes and refresh tokens, exact return
addresses. The tests cover each.

A client that knows only dynamic registration, or that returns to an address of its own scheme, cannot use the
button and connects with a token.

The farm makes a request to an address someone else wrote, so that request is limited to public addresses, port 443,
no redirects, five seconds and 32 KB.

Another kind of program that wants to sign in "with the farm" would need its own decision: these tokens reach
nothing but `/mcp`.
