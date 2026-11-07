import { Archive, WarningAlt } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { connectionKey, PRINTERS_KEY, VISIT_KEY } from '../../app/printers.ts';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { PRINTER_FILES_KEY } from '../files/queries.ts';
import type { SettingsOrigin } from '../printer/settingsOrigin.ts';
import { ARCHIVE_PRINTERS_KEY, archiveCheckKey } from './queries.ts';

export interface ArchiveDialogProps {
  printer: PrinterView;
  /** The page that opened the settings; the edit mode is the one place to return to. */
  from: SettingsOrigin | undefined;
  isOpen: boolean;
  onClose: () => void;
}

/** Asks before a printer leaves the farm for the archive, and says what else stops working. */
export function ArchiveDialog({ printer, from, isOpen, onClose }: ArchiveDialogProps) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const name = printer.name;

  // Asked each time the dialog opens, as lights change hands between visits.
  const check = useQuery({
    queryKey: archiveCheckKey(printer.id),
    enabled: isOpen,
    gcTime: 0,
    queryFn: async () => {
      const { data } = await api.GET('/api/printers/{id}/archive-check', {
        params: { path: { id: printer.id } },
      });
      return data ?? { sharedLights: [], folderHeir: null };
    },
  });

  const heir = check.data?.folderHeir;

  async function archive(): Promise<string | null> {
    const { response, error: failure } = await api.POST('/api/printers/{id}/archive', {
      params: { path: { id: printer.id } },
    });
    if (
      response.status === 409 &&
      (failure as { code?: string } | undefined)?.code === 'printing'
    ) {
      return t`${name} is printing. Wait for the print to finish, then archive it.`;
    }
    if (!response.ok) return errorMessage(failure) ?? t`The server did not archive the printer.`;
    queryClient.removeQueries({ queryKey: connectionKey(printer.id) });
    queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) =>
      list?.filter((view) => view.id !== printer.id),
    );
    void queryClient.invalidateQueries({ queryKey: ARCHIVE_PRINTERS_KEY });
    // Archiving a printer does not send a new visit on the event stream.
    void queryClient.invalidateQueries({ queryKey: VISIT_KEY });
    // A shared folder has a new owner now, with its own path prefix.
    void queryClient.invalidateQueries({ queryKey: PRINTER_FILES_KEY });
    void queryClient.invalidateQueries({ queryKey: ['printer-path'] });
    // The printer page is gone with the printer from the farm, so only the edit mode is a place to
    // return to. Changes left in the form are moot, so nothing is left to ask about.
    await navigate({ to: from === 'farm-edit' ? '/farm/edit' : '/', ignoreBlocker: true });
    return null;
  }

  return (
    <ConfirmDialog
      title={t`Archive ${name}?`}
      isOpen={isOpen}
      onClose={onClose}
      tone="brass"
      confirmLabel={t`Archive printer`}
      confirmIcon={Archive}
      onConfirm={archive}
    >
      <div className="flex flex-col gap-3">
        <p className="m-0">
          <Trans>
            {name} leaves the farm. Its history stays, and you can restore it from the archive.
          </Trans>
        </p>
        {heir != null && (
          <p className="m-0">
            <Trans>
              {heir} takes over the files folder {name} shares.
            </Trans>
          </p>
        )}
        {check.data?.sharedLights.map((light) => (
          <div key={light} className="flex gap-2 text-text">
            <span className="mt-0.5 shrink-0 text-check">
              <WarningAlt size={16} aria-hidden="true" />
            </span>
            <p className="m-0">
              <Trans>{light} goes dark until you pick another printer to switch it.</Trans>
            </p>
          </div>
        ))}
      </div>
    </ConfirmDialog>
  );
}
