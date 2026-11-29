# 0016. Contributors sign a licence grant

Status: Superseded by 0022 · Date: 2026-10-31 · Spec: contributor agent workflow design, "Licence and attribution"

## Context

ADR 0008 licenses the project under AGPL-3.0. The owner wants to keep the right to offer it under other
terms as well, for example a commercial licence next to AGPL-3.0. Code from invited contributors and
their AI agents now reaches the repository. Under AGPL-3.0 alone the owner could relicense only their own
code.

## Decision

- Every contributor signs a contributor licence agreement (`CLA.md`) before taking any issue.
- The CLA is a licence, not an assignment. The contributor keeps the copyright and grants the recipient a
  perpetual, worldwide, irrevocable licence with the right to sublicense, and to license the
  contribution under any terms, as long as it stays available under the project's licence of the day it
  was sent.
- The text follows the Harmony Individual Contributor License Agreement (HA-CLA-I), version 1.0, with
  the outbound licence "Option Five" (any licence). Harmony was chosen over the Apache ICLA because it
  states the right to relicense in so many words.
- A person signs, never an agent. The person answers for everything in their pull requests, including
  what an AI wrote. `Co-Authored-By` stays as disclosure of AI involvement, not a claim of authorship, so
  ADR 0009 holds.
- The first contributors sign the draft. A lawyer reads it later, and everyone signs the reviewed version
  again, which also covers their earlier contributions.
- Signing is a comment in a pinned "CLA signatures" issue until cla-assistant.io is set up. Signatures
  stay out of the repository.

This adds to ADR 0008 and does not reopen it: the project stays AGPL-3.0.

## Consequences

The owner can dual-license the project. Contributors have one more step before their first issue, and a
pull request from someone who has not signed is closed rather than finished by the owner. Until the
lawyer's review, the draft may not hold everywhere it is meant to; whether AI-written code can be
licensed at all is an open legal question that this record does not settle.
