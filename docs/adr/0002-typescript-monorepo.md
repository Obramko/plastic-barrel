# 0002. TypeScript monorepo on Node 24

Status: Accepted · Date: 2026-10-25 · Spec: 7.1, 7.9

## Context

The owner wants one language for the backend, the frontend, extensions and tooling. The product is several
cooperating parts (core, API, printer adapters, a simulator, bots, the web UI, a client SDK) that change
together and must share types.

## Decision

- TypeScript everywhere, strict mode, on Node.js 24 LTS. `pnpm install` refuses other Node majors.
- One pnpm workspace. Product packages live in `packages/` under the `@plastic-barrel/` scope; repository
  tooling lives in `tools/`.
- Biome for linting and formatting, vitest for tests. Node runs TypeScript tooling scripts directly through
  type stripping, so the code uses erasable syntax only.
- Packages are added when a milestone needs them, not ahead of time.

## Consequences

One toolchain and one lockfile for everything; shared types without publishing packages. Biome has fewer
lint rules than ESLint, so project-specific rules are written as Biome GritQL plugins. Contributors need
Node 24 and pnpm.
