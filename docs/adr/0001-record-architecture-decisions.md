# 0001. Record architecture decisions

Status: Accepted · Date: 2026-10-25 · Spec: none

## Context

Much of this project is written by coding agents that start every session without memory of earlier ones.
Without a written record they reopen settled questions ("why not NestJS?", "why not MySQL?") and drift
from what was agreed. Contributors from outside have the same problem.

## Decision

Architecture decisions are recorded as short Markdown files in `docs/adr`, numbered and never rewritten.
A change of mind is a new record that supersedes the old one.

## Consequences

Agents and contributors can check a decision and its reasons before proposing an alternative. Writing a
record costs a few minutes per decision. The design spec stays the description of what the product does;
the records explain why the main technical choices were made.
