import { Reset } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { BUILTIN_ROLES } from '@plastic-barrel/core';
import { useId, useState } from 'react';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { useRoleLabel } from './labels.ts';
import type { Role } from './queries.ts';
import { useRestoreRole } from './roleActions.ts';

/**
 * The built-in roles that are missing from `roles` (all but admin, which cannot be deleted), each
 * with a button that creates it again with the defaults. Nothing is drawn when none is missing.
 */
export function DeletedBuiltinRoles({ roles }: { roles: readonly Role[] }) {
  const { t } = useLingui();
  const titleId = useId();
  const label = useRoleLabel();
  const restore = useRestoreRole();
  const [restoring, setRestoring] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const missing = BUILTIN_ROLES.filter(
    (builtin) => !builtin.isAdmin && !roles.some((role) => role.name === builtin.name),
  );
  if (missing.length === 0) return null;

  async function bringBack(name: string) {
    setRestoring(name);
    setError(null);
    const problem = await restore(name);
    setRestoring(null);
    setError(problem);
  }

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2">
      <h3 id={titleId} className="m-0 font-semibold text-heading">
        <Trans>Deleted built-in roles</Trans>
      </h3>
      <p className="m-0 text-meta text-muted">
        <Trans>A restored role starts with its default permissions and no holders.</Trans>
      </p>
      {error !== null && <Alert tone="error">{error}</Alert>}
      <ul className="m-0 flex list-none flex-col p-0">
        {missing.map((builtin) => {
          const name = label({ name: builtin.name, labels: {} });
          return (
            <li
              key={builtin.name}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-rule border-b py-1 last:border-b-0"
            >
              <span>
                <span className="font-medium">{name}</span>{' '}
                <span className="mono text-meta text-muted">{builtin.name}</span>
              </span>
              <Button
                aria-label={t`Restore ${name}`}
                isPending={restoring === builtin.name}
                onPress={() => void bringBack(builtin.name)}
              >
                {restoring !== builtin.name && <Reset size={16} aria-hidden="true" />}
                <Trans>Restore</Trans>
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
