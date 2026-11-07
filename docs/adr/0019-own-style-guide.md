# 0019. Our own style guide replaces the design service

Status: Accepted · Date: 2026-11-07 · Spec: 2.3.1, 7.8, 10, C4

## Context

ADR 0010 made Better Design the design MCP, used as a consultant for the direction, for UI and UX principles and
for reviews. The code never depended on it: the tokens, the components on React Aria Components and the Carbon
icons are ours. Only the process went through the service. Its limit ran out on 2026-10-29 and again until
2026-11-24, and those reviews were done by hand.

The aim since day one is that the app does not look like another AI-generated tool (2.3.1). What already works
towards that sits in the code and in the owner's decisions under `docs/design`, spread over reviews of single
screens. A person or agent starting a new screen had to find it there, or ask the service for general advice.

## Decision

- `docs/design/style-guide.md` is the reference for UI work: tokens, components, spacing, type, words, states,
  icons, the dark theme, phone width. It records what the app does and what the owner decided. The owner decides
  changes to it.
- Its Review section replaces the service's review rules. An agent runs it alone on rendered screens at widths
  1728, 1440, 390 and 375.
- Better Design leaves the process. The `better-design` skill and its entry in `skills-lock.json` are removed, and
  nobody needs a key for it.
- The owner reviewed drawn examples of nine elements the app lacks, taken from what a catalog kit offers. The guide
  holds each decision and `docs/design/elements` the frames, so new elements start from those.
- `pnpm colours:check`, part of `pnpm check`, keeps colours in the tokens. Exceptions are listed by file and value
  with a reason.
- From ADR 0010 these stay: the "Instrument" direction, tokens written by hand, Carbon icons, fonts under an open
  licence.
- The owner still reviews mockups before UI code (7.8, C4). The design MCP those sections name no longer applies.

## Consequences

No account, limit or outside party stands between an agent and a finished review, and the rules no longer depend
on what a service chooses to return.

We lose the outside check of comprehension and spacing. The word counts, the comprehension tests and the measured
spacing came from something that had not built the screen; the guide's versions of them are done by hand, usually
by the agent that built it, and they will catch less. The owner's review is the only independent reading left.

The guide ages with the code, so a change to `tokens.css` or `packages/web/src/ui` may need a change to it. Older
plans, specs and mockup notes still mention Better Design; they are history and stay as they are.
