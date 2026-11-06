import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useApi } from '../../app/api.ts';
import { printersQuery } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { CheckWindow } from './CheckWindow.tsx';
import { PlatePicker } from './PlatePicker.tsx';
import { PRINT_START_KEY, printerPlatesQuery } from './queries.ts';
import { type OnceFile, type StartChoice, StartDialog } from './StartDialog.tsx';

export interface PrintFlowProps {
  printerId: string;
  onClose: () => void;
  /** Goes straight to this file's start dialog: "Print once" on the Files tab. */
  startWithFile?: OnceFile;
  /** Goes straight to this version's start dialog, as after linking a file. */
  startWithVersion?: string;
}

/**
 * A start by hand from one printer: the plate picker, the check window when the printer waits for a
 * person, then the start dialog (M2b spec 5.1 and 5.4).
 */
export function PrintFlow({ printerId, onClose, startWithFile, startWithVersion }: PrintFlowProps) {
  const { t } = useLingui();
  const api = useApi();
  const client = useQueryClient();
  const printer = useQuery(printersQuery(api)).data?.find((view) => view.id === printerId);
  const plates = useQuery(printerPlatesQuery(api, printerId));
  const [target, setTarget] = useState<StartChoice | null>(
    startWithFile === undefined ? null : { kind: 'file', file: startWithFile },
  );
  const [wanted, setWanted] = useState<{ versionId?: string; plateId?: string } | null>(
    startWithVersion === undefined ? null : { versionId: startWithVersion },
  );
  const [sawWait, setSawWait] = useState(false);
  const [goneOn, setGoneOn] = useState(false);
  const waits =
    printer !== undefined && (printer.needsCheck !== null || printer.state === 'awaiting_clear');

  useEffect(() => {
    if (target !== null && waits) setSawWait(true);
  }, [target, waits]);

  // A plate named by a file, or a version just linked, is chosen once the list holds it.
  useEffect(() => {
    if (wanted === null || plates.data === undefined) return;
    const choice = plates.data.printable.find(
      (candidate) =>
        candidate.versionId === wanted.versionId || candidate.plateId === wanted.plateId,
    );
    if (choice !== undefined) {
      setTarget({ kind: 'plate', choice });
      setWanted(null);
    }
  }, [wanted, plates.data]);

  if (printer === undefined) return null;
  const printerName = printer.name;

  if (target !== null) {
    if (waits || (sawWait && !goneOn)) {
      return <CheckWindow printer={printer} onGoOn={() => setGoneOn(true)} onClose={onClose} />;
    }
    return <StartDialog printer={printer} target={target} onClose={onClose} />;
  }
  if (wanted !== null && plates.data !== undefined) {
    return (
      <Modal title={t`Print on ${printerName}`} isOpen onOpenChange={(open) => !open && onClose()}>
        <Alert tone="warning">
          <Trans>This plate cannot print on {printerName} now.</Trans>
        </Alert>
        <div className="mt-4 flex justify-end">
          <Button variant="quiet" onPress={onClose}>
            <Trans>Close</Trans>
          </Button>
        </div>
      </Modal>
    );
  }
  return (
    <PlatePicker
      printer={printer}
      onPick={(choice) => setTarget({ kind: 'plate', choice })}
      onPickPlate={(plateId) => setWanted({ plateId })}
      onPrintOnce={(file) => setTarget({ kind: 'file', file })}
      onLinked={(versionId) => {
        setWanted({ versionId });
        void client.invalidateQueries({ queryKey: PRINT_START_KEY });
      }}
      onClose={onClose}
    />
  );
}
