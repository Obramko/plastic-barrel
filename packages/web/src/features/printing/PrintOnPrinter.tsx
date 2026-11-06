import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useApi } from '../../app/api.ts';
import { printersQuery } from '../../app/printers.ts';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { PrintFlow } from './PrintFlow.tsx';

export interface PrintOnPrinterProps {
  versionId: string;
  /** The plate's printer profile; only printers of it are offered. */
  profileId: string | null;
  onClose: () => void;
}

/** "Link and print": the file is linked, a person picks the printer, then the usual start. */
export function PrintOnPrinter({ versionId, profileId, onClose }: PrintOnPrinterProps) {
  const { t } = useLingui();
  const api = useApi();
  const printers = useQuery(printersQuery(api)).data ?? [];
  const [printerId, setPrinterId] = useState<string | null>(null);
  if (printerId !== null) {
    return <PrintFlow printerId={printerId} startWithVersion={versionId} onClose={onClose} />;
  }
  const fitting = printers.filter((printer) => printer.profileId === profileId);
  return (
    <Modal title={t`Print on which printer?`} isOpen onOpenChange={(open) => !open && onClose()}>
      <div className="flex flex-col gap-4">
        {fitting.length === 0 ? (
          <p className="m-0 text-muted">
            <Trans>No printer has this plate’s profile.</Trans>
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {fitting.map((printer) => (
              <li key={printer.id}>
                <Button
                  variant="plain"
                  className="w-full justify-start"
                  onPress={() => setPrinterId(printer.id)}
                >
                  {printer.name}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end">
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
        </div>
      </div>
    </Modal>
  );
}
