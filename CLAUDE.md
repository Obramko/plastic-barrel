@AGENTS.md

## Claude Code

- Use the `humanizer` and `avoid-ai-writing` skills for all prose that lands in the repository or on GitHub:
  docs, ADRs, PR and issue text, UI copy.
- Use the `andrej-karpathy-skills:karpathy-guidelines` skill when writing or reviewing code.
- When you design, frame the work with `superpowers:brainstorming`, then ask the owner your questions with the
  `grill-me:grill-me` skill: one branch of the decision tree at a time, one question per message, your
  recommendation first (see "How we work" in AGENTS.md).
- Use the context7 MCP server for library documentation instead of answering from memory.
- Follow `docs/design/style-guide.md` for any UI or mockup work (see ADR 0019 and AGENTS.md).
