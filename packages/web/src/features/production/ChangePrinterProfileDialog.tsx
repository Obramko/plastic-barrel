import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import type { Plate } from './queries.ts';

export interface ChangePrinterProfileDialogProps {
  plate: Plate;
  /** The printer profile the person picked; null keeps the dialog closed. */
  target: { id: string; name: string } | null;
  /** The plate's printer profile now. */
  currentName: string;
  onClose: () => void;
  /** Gets the plate as the server answers it after the change. */
  onChanged: (plate: Plate) => void;
}

/**
 * Asks before a plate moves to another printer profile (M2a spec 2.5): its versions' files were
 * sliced for the old one. On confirm the server moves each slot to the filament profile of the same
 * name under the new printer profile, creating a missing one without links; the tags stay.
 */
export function ChangePrinterProfileDialog({
  plate,
  target,
  currentName,
  onClose,
  onChanged,
}: ChangePrinterProfileDialogProps) {
  const { t } = useLingui();
  const api = useApi();
  const count = plate.versions.length;
  const name = plate.name;
  const targetName = target?.name ?? '';
  const [updateName, setUpdateName] = useState(true);
  // Only a name that holds the old profile says something wrong after the move.
  const holdsProfile = currentName !== '' && name.includes(currentName);
  const newName = name.replace(currentName, targetName);
  return (
    <ConfirmDialog
      title={t`Change the printer profile?`}
      isOpen={target !== null}
      onClose={onClose}
      tone="brass"
      confirmLabel={t`Change printer profile`}
      onConfirm={async () => {
        if (target === null) return null;
        const { data, error } = await api.PUT('/api/plates/{id}/printer-profile', {
          params: { path: { id: plate.id } },
          body: { printerProfileId: target.id },
        });
        if (data === undefined) return errorMessage(error);
        if (!holdsProfile || !updateName) {
          onChanged(data);
          return null;
        }
        const renamed = await api.PATCH('/api/plates/{id}', {
          params: { path: { id: plate.id } },
          body: { name: newName },
        });
        onChanged(renamed.data ?? data);
        return renamed.data === undefined ? errorMessage(renamed.error) : null;
      }}
    >
      <p className="m-0">
        {t({
          message: plural(count, {
            one: `${name} has # version sliced for ${currentName}. Its file may not print right on ${targetName}.`,
            other: `${name} has # versions sliced for ${currentName}. Their files may not print right on ${targetName}.`,
          }),
        })}
      </p>
      <p className="m-0 text-muted">
        <Trans>
          Each filament slot moves to the filament profile of the same name for {targetName}; a
          missing one is created without linked filaments. The tags stay.
        </Trans>
      </p>
      {holdsProfile && (
        <Checkbox isSelected={updateName} onChange={setUpdateName}>
          {t`Update the name: ${newName}`}
        </Checkbox>
      )}
    </ConfirmDialog>
  );
}
