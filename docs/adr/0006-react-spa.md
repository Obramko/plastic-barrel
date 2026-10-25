# 0006. React single-page app

Status: Accepted · Date: 2026-10-25 · Spec: 2.2.6, 7.4, 7.5, 7.6, 7.7, 7.8

## Context

The UI is a dashboard behind a login, used on desktop and, more often, on an operator's phone next to the
printers. It needs live data from the server and must not look like a stock component library. English
and Ukrainian ship together from the first release.

## Decision

- React with Vite, built as a single-page app and served by the Fastify server. No server-side rendering.
- TanStack Query and Router. WebSocket events update the query cache.
- React Aria Components for behaviour and accessibility, styled with Tailwind v4 and our own design tokens.
  The default Tailwind palette is removed from the theme.
- The operator's phone is a primary target: the app is a PWA with large targets for clearing and rejects.
- Lingui with ICU messages for translations, so Ukrainian plural forms work. CI fails when a Ukrainian
  string is missing. There is no Russian translation and there will be none.
- The visual language is designed from mockups, reviewed by the owner before UI code is written.

## Consequences

Coding agents write React more reliably than the alternatives, which matters for this project. Owning the
design tokens costs design work up front. Translations are part of every UI change.
