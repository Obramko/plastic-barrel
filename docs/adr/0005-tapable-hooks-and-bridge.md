# 0005. tapable hooks and a bridge to the remote API

Status: Accepted · Date: 2026-10-25 · Spec: 5.1.4, 5.1.5, 5.1.6, 5.3.1

## Context

Bots, camera checks, power readers and other extensions react to farm events, and some of them must be
able to stop a print from starting. The core must keep working when any extension is missing or broken,
and when the remote API is switched off entirely.

## Decision

- The core exposes hooks built with tapable (webpack's hook library): events as `AsyncParallelHook`, guards
  as `AsyncSeriesBailHook` (the first veto wins), filtering and ranking of scheduling candidates as
  waterfall hooks.
- tapable has no timeouts, so we add them. Every guard has a timeout and a fail-closed or fail-open policy,
  so a dead extension can neither switch off a safety check unnoticed nor stop the farm.
- A thin bridge module taps the core hooks and translates them to the public remote API, and passes
  commands back. Switching off the remote API removes only the bridge.
- Hooks and APIs are designed as if we did not know who will use them. Work is named by capability, never
  by consumer.

## Consequences

Extensions run in-process or out-of-process through the same contract. The core can be tested without any
network layer. Timeouts and failure policies are our code to maintain, and hook signatures become a public
contract that needs care when it changes.
