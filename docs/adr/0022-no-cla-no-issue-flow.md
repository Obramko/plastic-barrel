# 0022. No CLA and no issue-based contributor flow

Status: Accepted · Date: 2026-11-29 · Spec: first public release design (`2026-11-29-public-release-design.md`),
sections 4.4 and 7

## Context

ADR 0016 asked every contributor to sign a licence grant before taking an issue, and `CONTRIBUTING.md`
described how invited contributors took GitHub issues labelled `agent-task` and built them with their own
AI agents. The first public release moves the project to a new repository with a rewritten history. Work
there is queued in the plan files under `docs/superpowers/plans/`, not in GitHub issues, and no outside
contributor is taking part.

## Decision

- `CLA.md`, the contributor agent guide (`docs/contributing/agent-contributors.md`), the `agent-task` issue
  template and the CLA checkbox in the pull request template are removed.
- The project does not work through labelled GitHub issues. The new repository gets no labels and no
  pinned signatures issue.
- The CLA comes back, with a new record, when the first outside contributor wants to send code.
- The AI disclosure rules of ADR 0009 stay as they are.

This supersedes ADR 0016. ADR 0008 holds: the project stays AGPL-3.0.

## Consequences

Contributors have one step less, and the documents describe only how the project works today. Code
accepted without a licence grant can be relicensed only with its author's consent, so a pull request from
an outside contributor waits until the CLA question is settled again.
