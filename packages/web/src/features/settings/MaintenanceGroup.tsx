import { useLingui } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { FieldGroup } from '../../ui/FieldGroup.tsx';

/**
 * The heading of the machine care settings, such as the bed level check. The farm settings page has
 * a tab of this name; a dialog or a page without tabs puts the same settings under this heading.
 */
export function MaintenanceGroup({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  return (
    <FieldGroup
      legend={t`Maintenance`}
      description={t`Checks that keep the printers in good shape.`}
    >
      {children}
    </FieldGroup>
  );
}
