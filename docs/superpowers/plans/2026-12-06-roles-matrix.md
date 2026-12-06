# The built-in roles and the roles matrix: plan

Design: `docs/superpowers/specs/2026-12-06-roles-matrix-design.md`. Size M, one pull request.

## Tasks

1. **Default permissions** (`packages/core/src/builtin-roles.ts`). Tests first in
   `builtin-roles.test.ts`: the role order (admin, manager, operator, dispatcher, viewer, kiosk); the
   manager's list; the dispatcher is the operator plus `prints.dispatch`; operator and dispatcher hold
   `presence.report`; no built-in role but admin holds a restricted permission, `prints.dispatch` is
   the dispatcher's alone. Then add `manager` after `admin` and change the lists.
2. **Delivery on an existing farm** (`builtin-delivery.test.ts`). A test that a farm delivered with the
   old constant gets `manager` and the three new permissions on the next start, and that a farm whose
   owner made a `manager` role keeps it untouched.
3. **The matrix in groups** (`packages/web/src/features/access`). Tests first in `Access.test.tsx`: the
   table has a row group per heading in order; every core permission sits in exactly one group (a unit
   test over the group list against `PERMISSIONS`); an unknown permission lands under "Other";
   `queues.rows` shows its label. Then group `PERMISSIONS`, render a `tbody` per group with a heading
   row, make the head row and the group heading sticky, and add the label and hint of `queues.rows`.
4. **Messages**: `pnpm i18n:extract`, the Ukrainian texts, `pnpm i18n:check`.
5. **Documentation**: the roles table in `docs/user/{en,uk}/getting-started/first-sign-in.md`, the
   stamp, the shot `access-add-user` (the dialog lists six roles now); spec 6.2 and the backlog of the
   farm manager design; `docs/api/permissions.md` if it lists the built-in roles.
6. **Render and review**: the Access page at 1728, 1440, 390 and 375 in both languages against the
   style guide's Review.
