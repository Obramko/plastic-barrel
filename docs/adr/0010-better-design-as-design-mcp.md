# 0010. Better Design as the design MCP

Status: Superseded by 0019 · Date: 2026-10-25 · Spec: 7.8, 10, C4

## Context

The spec asks for UI mockups made with a design MCP and reviewed by the owner before UI code is
written (C4). The first mockups, drawn without one, were rejected for looking like every other
AI-generated dashboard. ADR 0006 fixes the stack: React Aria Components, Tailwind v4 and our own design
tokens.

Better Design is a hosted MCP server that suggests design systems and returns UI and UX principles and
review rules. Its terms let users use generated output, including commercially, but the rights end
when the account is closed and no licence covers the kits themselves. Its catalog kits are shadcn
components on Radix.

## Decision

- Better Design is the design MCP. The `better-design` skill lives in `.agents/skills/` (pinned in
  `skills-lock.json`); each developer connects the MCP with their own key, outside the repository.
- We use it as a consultant: to choose a visual direction, to look up UI and UX principles and to
  review mockups and UI code against its rules.
- Nothing it generates is committed as is. Kits, component code and token files stay out of the
  repository. Our tokens are written by us in the chosen direction; components are built on React Aria.
- The first direction is "Instrument": a dark metrics console with nested panels, a machined gold
  accent and dense technical data. Brand-named catalog systems are not used.
- Icons come from IBM's Carbon icon set (Apache 2.0), taken from its own repository. Fonts must carry an
  open licence such as OFL.

## Consequences

The look is ours and its licence is clear, at the cost of writing tokens by hand. The service is free up
to 300 tool calls a month, enough for mockups and reviews. If Better Design goes away, only the
guidance is lost; the repository keeps working.
