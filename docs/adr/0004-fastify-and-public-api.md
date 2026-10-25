# 0004. Fastify and a public API contract

Status: Accepted · Date: 2026-10-25 · Spec: 5.3, 7.2

## Context

The server streams large gcode uploads, keeps WebSocket connections to browsers and extensions, and
validates every request. Extensions (bots, camera checks, an AI assistant) use the same API as the web UI.
That API must not grow private shortcuts for our own frontend.

## Decision

- Fastify for HTTP and WebSocket, with its schema validation and streaming multipart support.
- No NestJS. Its dependency injection and decorators would duplicate the hook system the core already has
  (ADR 0005).
- The REST API is described by OpenAPI 3.1, generated from schemas in code (TypeBox or zod, chosen when the
  API package is written). The event stream over WebSocket is described by AsyncAPI.
- A typed client is generated from the OpenAPI document. The web UI and every extension use that client.
  No tRPC, since it serves TypeScript consumers only.

## Consequences

Third parties can write extensions in any language from the published contract. Every endpoint needs a
schema, which is extra work for internal-looking features. The frontend can only do what the public API
allows.
