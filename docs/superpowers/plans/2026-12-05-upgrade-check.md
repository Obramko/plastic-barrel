# Upgrades between releases (P33)

Release plan `2026-11-29-public-release.md`, P33; spec `2026-11-29-public-release-design.md` sections 10
and 11 (R7: the upgrade test starts from the image the live farm runs today, migrations are never squashed).

**Goal:** before a release, a test shows that a busy farm on the previous image upgrades to the release
candidate with its data intact and can roll back to the backup taken before; the docs say how to back up,
upgrade and roll back; each release's notes list its migrations.

**Baseline:** the live farm runs commit `3295489a` (migrations up to 0148). The candidate is the image
built from the working tree. The test needs Docker and minutes, so it is a tool run by hand and by a
workflow, not part of `pnpm check`.

## Tasks

1. **A busy farm as SQL** (`tools/upgrade-check/farm.ts`, test first). A pure function gives the SQL that
   fills a farm on the baseline schema: about 30 printers, 20 plates with 40 versions whose original and
   marked gcode are stored files, parts, products, customers, 400 orders, queues with the old conditions
   (ends, spool, days, window, people on shift), about 8,000 print runs and 10,000 notifications, all cat
   names and generated values with fixed ids. It also returns the facts the check reads back.
2. **The upgrade check** (`tools/upgrade-check/run.ts`, `pnpm upgrade:check`). Under its own project
   name, port and env file, like `pnpm docker:check`:
   - build the baseline image from its commit (or take an image) and the candidate from the tree;
   - start the baseline with the baseline's compose file, fill the farm, check the old server reads it;
   - count every table, read a few known rows through SQL and the API;
   - back up with the backup command, as the docs say;
   - upgrade as the docs say: the candidate's compose file, the new tag, `up -d --wait`;
   - check the migrations ran, no table lost rows except where a migration says so, the known rows came
     through (queue conditions as a tree, marked copies made from their originals with the same bytes),
     the server answers;
   - check the baseline refuses the upgraded database;
   - roll back as the docs say: drop the upgraded data, restore the backup with the baseline image,
     check the counts and that it answers.
3. **Migrations in the release notes** (`tools/release/migrations.ts`, test first): the migrations a tag
   adds over the previous tag, read from `packages/db/src/migrations.ts` at both refs, each with the first
   sentence of its doc comment. `release.yml` appends them to the GitHub release.
4. **A workflow** `upgrade-check.yml`: by hand, and on pull requests that change migrations.
5. **Docs.** `docs/user` Docker Compose page (en, uk): back up before an upgrade, upgrade, roll back with
   the exact commands the check runs. `AGENTS.md` command table, `CONTRIBUTING.md` "Releases".

## Checks

- `pnpm exec vitest run tools/upgrade-check tools/release`, `pnpm --filter @plastic-barrel/tools typecheck`.
- `pnpm upgrade:check` once on this machine, under `nice -n 19`.
- The workflows by reading. Nothing runs against GHCR or the live farm.
