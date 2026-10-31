import { Renew } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { mergePrinter } from '../../app/events.ts';
import { PRINTERS_KEY, VISIT_KEY } from '../../app/printers.ts';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { ARCHIVE_PRINTERS_KEY, type ArchivedPrinter, archivedPrinterQuery } from './queries.ts';

export interface RestoreDialogProps {
  printer: { id: string; name: string };
  isOpen: boolean;
  onClose: () => void;
}

/**
 * Asks before an archived printer comes back to the farm. It tries its old name first; when another
 * printer has taken it, the dialog asks for a new one and sends that with the next confirm.
 */
export function RestoreDialog({ printer, isOpen, onClose }: RestoreDialogProps) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const name = printer.name;
  /** Set once the old name was refused; the field then asks for another. */
  const [asking, setAsking] = useState(false);
  const [newName, setNewName] = useState('');

  useEffect(() => {
    if (isOpen) setAsking(false);
  }, [isOpen]);

  async function restore(): Promise<string | null> {
    const wanted = asking ? newName.trim() : null;
    const {
      data,
      response,
      error: failure,
    } = await api.POST('/api/archive/printers/{id}/restore', {
      params: { path: { id: printer.id } },
      body: wanted === null ? {} : { name: wanted },
    });
    if (
      response.status === 409 &&
      (failure as { code?: string } | undefined)?.code === 'name_taken'
    ) {
      const refused = wanted ?? name;
      if (!asking) setNewName(`${name} 2`);
      setAsking(true);
      return t`Another printer on the farm is called ${refused}. Choose a new name.`;
    }
    if (data === undefined)
      return errorMessage(failure) ?? t`The server did not restore the printer.`;
    // The printer page opens at once, so the printer is in the list before it asks for it.
    queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) => mergePrinter(list, data));
    queryClient.setQueryData<ArchivedPrinter[]>(ARCHIVE_PRINTERS_KEY, (list) =>
      list?.filter((entry) => entry.id !== printer.id),
    );
    await navigate({
      to: '/printers/$printerId',
      params: { printerId: printer.id },
      ignoreBlocker: true,
    });
    queryClient.removeQueries({ queryKey: archivedPrinterQuery(api, printer.id).queryKey });
    void queryClient.invalidateQueries({ queryKey: PRINTERS_KEY });
    void queryClient.invalidateQueries({ queryKey: ARCHIVE_PRINTERS_KEY, exact: true });
    // A restored printer has no place, so the plan of the next visit may change.
    void queryClient.invalidateQueries({ queryKey: VISIT_KEY });
    return null;
  }

  return (
    <ConfirmDialog
      title={t`Restore ${name}?`}
      isOpen={isOpen}
      onClose={onClose}
      tone="brass"
      confirmLabel={t`Restore`}
      confirmIcon={Renew}
      isConfirmDisabled={asking && newName.trim() === ''}
      onConfirm={restore}
    >
      <div className="flex flex-col gap-3">
        <p className="m-0">
          <Trans>
            {name} comes back without a place and needs a check before it prints on its own.
          </Trans>
        </p>
        {asking && (
          <TextField label={t`New name`} value={newName} onChange={setNewName} autoFocus />
        )}
      </div>
    </ConfirmDialog>
  );
}
