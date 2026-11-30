# SQLite instead of PostgreSQL

Listed as a platform idea in the main spec (12.4); closed on 29 November 2026 when the scope of the first
public release was chosen.

## What it was

The idea of running the farm on SQLite, for an install without a database server. The main spec kept the
door open: the database is reached through Kysely "so that another dialect stays possible".

## Why it went

The compose file brings PostgreSQL anyway, so a small farm gains little. The code relies on PostgreSQL
features (main spec 7.3): LISTEN/NOTIFY, advisory locks for the migration lock, `jsonb` and `timestamptz`,
and every migration and database test runs on PostgreSQL.

## What replaced it

PostgreSQL only, as ADR 0003 says. Kysely stays, for its query builder rather than for a second dialect.

## Text removed from the main spec

These statements of `docs/superpowers/specs/2026-10-25-farm-manager-design.md` were cut when the spec
was cleaned for the first public release. Numbers refer to that spec.

<details>
<summary>1 statement</summary>

> {12.4} Platform: horizontal scaling beyond one instance (for farms past about 50 printers), maintenance
> log plugin, OIDC, per-location permissions, SQLite, 3MF, YAML config
> export and import, a backup button, a Helm chart, an Unraid template, a Home Assistant add-on.

</details>
