# Merging parts, implementation plan

Spec: `docs/superpowers/specs/2026-12-28-merge-parts-design.md`. One branch, one pull request, test first.

## Constraints

- One transaction for a merge. The preview runs the same code and rolls back.
- `packages/web/src/features/fill` belongs to another session.
- Only touched tests, under `nice -n 19` with one worker.

## Tasks

- [x] 1. `core/src/production/margins.ts`: `joinMargins`, the margin of two lines in one, with tests.
- [x] 2. Migration `0183-part-merges.ts`: the table, `catalog.merge` for roles and tokens; `docs/schema.md`;
  the permission in `core` (built-in roles, included views), `api/src/permissions.ts`, the web's permission
  list and `docs/api/permissions.md`.
- [x] 3. `db/src/part-merge.ts`: `PART_COLUMNS`, `mergeParts` and `previewMerge`. Tests: coverage of the schema,
  no old id left, and each line of the spec's tables in sections 3 and 4.
- [x] 4. `db/src/parts.ts`: `mergedNames` on read, the part an old id became. `db/src/search.ts`: old names.
- [x] 5. `api`: the two routes, `GET /api/parts/{id}` by an old id, announcements, old names in
  `plate-matching.ts`; `pnpm api:generate`.
- [x] 6. `web`: `MergePartsDialog.tsx`, the button and the old names on `PartDetail.tsx`, following an old link;
  Ukrainian texts.
- [x] 7. `docs/user` in both languages with screenshots; `docs/architecture.md`.
- [x] 8. Render at 1728, 1440, 390 and 375 in both languages and walk the style guide's review.
- [x] 9. The checks of what changed, main again, the pull request.
