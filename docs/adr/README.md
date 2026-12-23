# Architecture decision records

Each file records one decision: what was decided, why, and what it costs. Records are numbered and never
rewritten. When a decision changes, a new record replaces it and the old one gets
`Status: Superseded by NNNN`.

Format: title, `Status`, `Date`, `Spec` (sections of the design spec the decision comes from), then
Context, Decision and Consequences. One page at most.

| Record | Decision |
|---|---|
| [0001](0001-record-architecture-decisions.md) | Keep architecture decisions as records in `docs/adr` |
| [0002](0002-typescript-monorepo.md) | TypeScript monorepo on Node 24, pnpm, Biome and vitest |
| [0003](0003-postgresql-with-kysely.md) | PostgreSQL only, accessed through Kysely |
| [0004](0004-fastify-and-public-api.md) | Fastify with a public OpenAPI and AsyncAPI contract |
| [0005](0005-tapable-hooks-and-bridge.md) | tapable hooks in the core, a bridge to the remote API |
| [0006](0006-react-spa.md) | React single-page app with our own design tokens |
| [0007](0007-single-instance-core.md) | One core instance per farm |
| [0008](0008-agpl-licence.md) | AGPL-3.0 |
| [0009](0009-commits-and-ai-disclosure.md) | Conventional Commits, squash merges, AI disclosure |
| [0010](0010-better-design-as-design-mcp.md) | Better Design as the design MCP, used as a consultant only (superseded by 0019) |
| [0011](0011-settings-and-places.md) | Settings in the database with per-person overrides; places for printers |
| [0012](0012-printer-catalog-sources.md) | Printer models come from pluggable catalog sources; the server keeps the pictures |
| [0013](0013-settings-cascade.md) | Settings resolve along named scales of levels, from the most specific one found |
| [0014](0014-file-storage-layer.md) | Files are stored once by content in pluggable backends |
| [0015](0015-camera-light.md) | Camera lights follow leases; a printer's lights come from its model, profile and printer |
| [0016](0016-contributor-licence-agreement.md) | Contributors sign a licence grant that allows relicensing; the contributor keeps the copyright (superseded by 0022) |
| [0017](0017-planned-visits-replace-rounds.md) | Planned visits replace the scheduler's rounds: one model for the engine, the farm page and the bots |
| [0018](0018-modules.md) | Optional features are modules, installed from a list in the environment (proposed) |
| [0019](0019-own-style-guide.md) | Our own style guide replaces the design service; UI review runs without an outside service |
| [0020](0020-one-visit-message-called-earlier.md) | Channels send one message per visit, and call before the visit's last printer is ready (proposed) |
| [0021](0021-queue-player-replaces-scheduler.md) | A queue player replaces the scheduler, stock and batches; schedulers sit behind one interface |
| [0022](0022-no-cla-no-issue-flow.md) | No CLA and no issue-based contributor flow; a CLA comes back only with an outside contributor |
| [0023](0023-farm-writes-camera-entries.md) | The farm writes its own camera entries, and Fluidd's chosen camera, into a printer's Moonraker |
| [0024](0024-console-sends-free-gcode.md) | A console sends free G-code through a check of its own; every other line stays a typed step (the check superseded by 0025) |
| [0025](0025-console-checks-nothing.md) | The console sends whatever a person types, unchecked, as Fluidd's does |
| [0026](0026-the-farm-signs-ai-clients-in.md) | The farm is the authorization server for AI clients and takes no registrations |
| [0027](0027-settings-on-a-queue.md) | A queue holds settings of its own: farm, location, queue |
| [0028](0028-an-ai-proposes-and-a-button-does-it.md) | A model only proposes a change; the farm looks it up, asks, and does it after a person's press |
