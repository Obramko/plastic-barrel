import { TrashCan } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { TextField } from '../../ui/TextField.tsx';
import {
  ARCHIVE_PRINTERS_KEY,
  type ArchivedPrinter,
  type ArchivedPrinterDetail,
  archivedPrinterQuery,
} from './queries.ts';

export interface DeleteArchivedDialogProps {
  printer: ArchivedPrinterDetail;
  isOpen: boolean;
  onClose: () => void;
}

/**
 * Asks before an archived printer and its history are removed for good. It says what goes with it,
 * and the button stays off until the printer's name is typed exactly.
 */
export function DeleteArchivedDialog({ printer, isOpen, onClose }: DeleteArchivedDialogProps) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const name = printer.name;
  const { log, bedMeasurements, configVersions } = printer.counts;
  const [typed, setTyped] = useState('');

  useEffect(() => {
    if (isOpen) setTyped('');
  }, [isOpen]);

  async function remove(): Promise<string | null> {
    const { response, error: failure } = await api.DELETE('/api/printers/{id}', {
      params: { path: { id: printer.id } },
    });
    if (!response.ok) return errorMessage(failure) ?? t`The server did not delete the printer.`;
    // The list drops the printer before the page shows it; the server's list follows.
    queryClient.setQueryData<ArchivedPrinter[]>(ARCHIVE_PRINTERS_KEY, (list) =>
      list?.filter((entry) => entry.id !== printer.id),
    );
    await navigate({ to: '/archive', ignoreBlocker: true });
    queryClient.removeQueries({ queryKey: archivedPrinterQuery(api, printer.id).queryKey });
    queryClient.removeQueries({ queryKey: [...PRINTERS_KEY, printer.id] });
    void queryClient.invalidateQueries({ queryKey: ARCHIVE_PRINTERS_KEY, exact: true });
    return null;
  }

  return (
    <ConfirmDialog
      title={t`Delete ${name} for good?`}
      isOpen={isOpen}
      onClose={onClose}
      confirmLabel={t`Delete for good`}
      confirmIcon={TrashCan}
      isConfirmDisabled={typed !== name}
      onConfirm={remove}
    >
      <div className="flex flex-col gap-3">
        <p className="m-0">
          <Trans>This removes:</Trans>
        </p>
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-text">
          <li>{t({ message: plural(log, { one: '# log entry', other: '# log entries' }) })}</li>
          <li>
            {t({
              message: plural(bedMeasurements, {
                one: '# bed measurement',
                other: '# bed measurements',
              }),
            })}
          </li>
          <li>
            {t({
              message: plural(configVersions, {
                one: '# configuration version',
                other: '# configuration versions',
              }),
            })}
          </li>
        </ul>
        <p className="m-0">
          <Trans>Notifications about {name} stay. This cannot be undone.</Trans>
        </p>
        <TextField
          label={t`Type ${name} to confirm`}
          value={typed}
          onChange={setTyped}
          autoComplete="off"
        />
      </div>
    </ConfirmDialog>
  );
}
