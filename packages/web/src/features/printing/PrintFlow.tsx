import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useApi } from '../../app/api.ts';
import { printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NextRowPanel } from '../queues/NextRowPanel.tsx';
import { PlateActions } from '../queues/PlateActions.tsx';
import { CheckWindow } from './CheckWindow.tsx';
import { PlatePicker } from './PlatePicker.tsx';
import {
  type PlateChoice,
  PRINT_START_KEY,
  printerPlatesQuery,
  type RefusedPlate,
} from './queries.ts';
import { useRefusalText } from './refusals.ts';
import {
  type OnceFile,
  type OneOffTarget,
  type PlateTarget,
  type StartChoice,
  StartDialog,
} from './StartDialog.tsx';

export interface PrintFlowProps {
  printerId: string;
  onClose: () => void;
  /** Goes straight to this file's start dialog: "Print once" on the Files tab. */
  startWithFile?: OnceFile;
  /** Goes straight to the start dialog of a one-off file the farm keeps (plain printing 4.2). */
  startWithUpload?: OneOffTarget;
  /** Goes straight to this version's start dialog, as after linking a file. */
  startWithVersion?: string;
  /**
   * Goes straight to the start dialog of a version that printed before, such as a repeat from the
   * History tab; unlike `startWithVersion` it need not be the plate's newest version.
   */
  startWithPlate?: PlateTarget;
  /**
   * The plate picker is a section of the printer's Print tab instead of a dialog: the start dialog
   * opens over it, and closing that returns to the list.
   */
  inline?: boolean;
}

/** Why the plate a person asked for does not print here; the plate picker lists none of these. */
function PlateRefused({
  printerName,
  refused,
  onClose,
}: {
  printerName: string;
  refused: RefusedPlate | undefined;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const refusalText = useRefusalText(printerName);
  return (
    <Modal title={t`Print on ${printerName}`} isOpen onOpenChange={(open) => !open && onClose()}>
      <div className="flex flex-col gap-2">
        {refused === undefined ? (
          <Alert tone="warning">
            <Trans>This plate cannot print on {printerName} now.</Trans>
          </Alert>
        ) : (
          refused.refusals.map((refusal) => (
            <Alert key={refusal} tone="warning">
              {refusalText(refusal, refused.bedOverrun)}
            </Alert>
          ))
        )}
      </div>
      <div className="mt-4 flex justify-end">
        <Button variant="quiet" onPress={onClose}>
          <Trans>Close</Trans>
        </Button>
      </div>
    </Modal>
  );
}

/**
 * A start by hand from one printer: the plate picker, the check window when the printer waits for a
 * person, then the start dialog (M2b spec 5.1 and 5.4).
 */
export function PrintFlow({
  printerId,
  onClose,
  startWithFile,
  startWithUpload,
  startWithVersion,
  startWithPlate,
  inline = false,
}: PrintFlowProps) {
  const api = useApi();
  const client = useQueryClient();
  const me = useMe().data;
  const canQueue = me != null && (can(me, 'queues.rows') || can(me, 'prints.start'));
  const printer = useQuery(printersQuery(api)).data?.find((view) => view.id === printerId);
  const plates = useQuery(printerPlatesQuery(api, printerId));
  const [target, setTarget] = useState<StartChoice | null>(
    startWithFile !== undefined
      ? { kind: 'file', file: startWithFile }
      : startWithUpload !== undefined
        ? { kind: 'upload', upload: startWithUpload }
        : startWithPlate !== undefined
          ? { kind: 'plate', choice: startWithPlate }
          : null,
  );
  const [wanted, setWanted] = useState<{ versionId?: string; plateId?: string } | null>(
    startWithVersion === undefined ? null : { versionId: startWithVersion },
  );
  // A version just linked is missing from a list read before it, so nothing is said until a new one.
  const [reading, setReading] = useState(startWithVersion !== undefined);
  const [sawWait, setSawWait] = useState(false);
  const [goneOn, setGoneOn] = useState(false);
  const waits =
    printer !== undefined && (printer.needsCheck !== null || printer.state === 'awaiting_clear');

  useEffect(() => {
    if (target !== null && waits) setSawWait(true);
  }, [target, waits]);

  // What stands in the way of a start follows the printer, such as heaters turned off from here.
  const state = printer?.state;
  const stateSeen = useRef(state);
  useEffect(() => {
    const seen = stateSeen.current;
    stateSeen.current = state;
    if (seen === undefined || seen === state) return;
    void client.invalidateQueries({ queryKey: PRINT_START_KEY });
  }, [state, client]);

  useEffect(() => {
    if (!reading) return;
    void client.invalidateQueries({ queryKey: PRINT_START_KEY }).then(() => setReading(false));
  }, [reading, client]);

  const answer = wanted === null || reading || plates.isError ? undefined : plates.data;
  const isWanted = (candidate: { plateId: string; versionId: string | null }) =>
    candidate.versionId === wanted?.versionId || candidate.plateId === wanted?.plateId;
  const choice = answer?.printable.find(isWanted);

  // A plate named by a file, or a version just linked, is chosen once the list holds it.
  useEffect(() => {
    if (choice === undefined) return;
    setTarget({ kind: 'plate', choice });
    setWanted(null);
  }, [choice]);

  if (printer === undefined) return null;
  const printerName = printer.name;

  // Inline, the picker stays and a closed dialog leads back to it.
  const close = inline
    ? () => {
        setTarget(null);
        setWanted(null);
      }
    : onClose;
  const dialog =
    target !== null ? (
      waits || (sawWait && !goneOn) ? (
        <CheckWindow printer={printer} onGoOn={() => setGoneOn(true)} onClose={close} />
      ) : (
        <StartDialog printer={printer} target={target} onClose={close} />
      )
    ) : answer !== undefined && choice === undefined ? (
      <PlateRefused
        printerName={printerName}
        refused={answer.refused.find(isWanted)}
        onClose={close}
      />
    ) : null;
  if (dialog !== null && !inline) return dialog;
  return (
    <>
      {dialog}
      {inline && (
        <NextRowPanel
          printer={printer}
          onStart={({ rowId, versionId }) => {
            const listed = plates.data?.printable.find((entry) => entry.versionId === versionId);
            if (listed === undefined) {
              setWanted({ versionId });
              return;
            }
            setWanted(null);
            setTarget({ kind: 'plate', choice: listed, rowId });
          }}
        />
      )}
      <PlatePicker
        inline={inline}
        printer={printer}
        onPick={(choice) => {
          setWanted(null);
          setTarget({ kind: 'plate', choice });
        }}
        onPickPlate={(plateId) => setWanted({ plateId })}
        onPrintOnce={(file) => {
          setWanted(null);
          setTarget({ kind: 'file', file });
        }}
        onRepeat={(again) => {
          setWanted(null);
          setTarget(again);
        }}
        onLinked={(versionId) => {
          setWanted({ versionId });
          setReading(true);
        }}
        onClose={onClose}
        {...(inline
          ? {
              rowActions: (choice: PlateChoice) => (
                <PlateActions
                  printer={printer}
                  canQueue={canQueue}
                  plate={{
                    plateId: choice.plateId,
                    plateName: choice.plateName,
                    printS: choice.historyS ?? choice.durationS,
                    parts: choice.parts,
                  }}
                  onPrint={() => {
                    setWanted(null);
                    setTarget({ kind: 'plate', choice });
                  }}
                />
              ),
            }
          : {})}
      />
    </>
  );
}
