# 0003. PostgreSQL with Kysely

Status: Accepted · Date: 2026-10-25 · Spec: 7.3

## Context

The owner first considered supporting both PostgreSQL and MySQL. Supporting two databases doubles every
migration, query test and CI run for the lifetime of the project. Users get the database from the
project's docker compose file, so few of them would bring their own MySQL. A single-container install on
small hardware is a more likely request, and that points to SQLite.

## Decision

PostgreSQL is the only supported database. Data access goes through Kysely, a typed query builder with
PostgreSQL, MySQL and SQLite dialects, so a second dialect stays possible without rewriting queries. The
design may rely on LISTEN/NOTIFY, advisory locks (single scheduler leader, migrations), jsonb (plugin
settings) and timestamptz (schedules and rounds).

## Consequences

One database to test and document. Some PostgreSQL features in use will need replacements if SQLite
support is added later. No ORM: the schema is described by migrations and Kysely types.
