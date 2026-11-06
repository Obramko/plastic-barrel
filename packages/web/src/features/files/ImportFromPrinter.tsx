import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useApi } from '../../app/api.ts';
import { profilesQuery } from '../../app/models.ts';
import { printersQuery } from '../../app/printers.ts';
import { Modal } from '../../ui/Modal.tsx';
import { Select } from '../../ui/Select.tsx';
import { PrinterFileBrowser } from './PrinterFileBrowser.tsx';

/** "Import from a printer" on the Plates screen (screens README 11): a printer, then its files. */
export function ImportFromPrinter({ onClose }: { onClose: () => void }) {
  const { t } = useLingui();
  const api = useApi();
  const printers = useQuery(printersQuery(api)).data ?? [];
  const profiles = useQuery(profilesQuery(api)).data ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  const printer = printers.find((candidate) => candidate.id === chosen) ?? printers[0];
  return (
    <Modal
      title={t`Import from a printer`}
      wide
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Select
        label={t`Printer`}
        layout="stacked"
        value={printer?.id ?? ''}
        onChange={setChosen}
        options={printers.map(({ id, name, profileId }) => {
          const profile = profiles.find((candidate) => candidate.id === profileId)?.name;
          return { id, label: profile === undefined ? name : `${name} (${profile})` };
        })}
      />
      {printer !== undefined && (
        <PrinterFileBrowser
          key={printer.id}
          printerId={printer.id}
          printerName={printer.name}
          mode="import"
          onClose={onClose}
        />
      )}
    </Modal>
  );
}
