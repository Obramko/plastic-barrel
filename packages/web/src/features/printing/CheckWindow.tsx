import { Checkmark } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { mergePrinter } from '../../app/events.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { useCheckReason } from '../farm/states.tsx';
import { Cameras } from '../printer/Cameras.tsx';
import { PrinterSays } from '../printer/PrinterSays.tsx';
import { ClearButton } from './ClearButton.tsx';
import { StrayHeatPanel } from './StrayHeat.tsx';

export interface CheckWindowProps {
  printer: PrinterView;
  onGoOn: () => void;
  onClose: () => void;
}

/** Before a start: the camera, what the manager knows, "Checked" and "Cleared" (spec 5.4). */
export function CheckWindow({ printer, onGoOn, onClose }: CheckWindowProps) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const checkReason = useCheckReason();
  const canOperate = me != null && can(me, 'printers.operate');
  const [failed, setFailed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const printerName = printer.name;
  const needsCheck = printer.needsCheck !== null;
  const notCleared = printer.state === 'awaiting_clear';

  async function check() {
    setPending(true);
    setFailed(false);
    try {
      const { data } = await api.POST('/api/printers/needs-check/clear', {
        body: { ids: [printer.id] },
      });
      if (data === undefined) {
        setFailed(true);
        return;
      }
      queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) =>
        data.reduce<PrinterView[] | undefined>((acc, view) => mergePrinter(acc, view), list),
      );
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  const reason = printer.needsCheck === null ? null : checkReason(printer.needsCheck.reason);
  return (
    <Modal
      title={t`Before printing on ${printerName}`}
      isOpen
      wide
      onOpenChange={(open) => !open && onClose()}
    >
      <div className="grid min-w-0 items-start gap-6 desk:grid-cols-2">
        <Cameras printer={printer} compact />
        <div className="flex min-w-0 flex-col gap-4">
          <p className="m-0 text-muted">
            <Trans>
              {printerName} is not ready for a new print yet. Look at the bed on the camera, then
              confirm both.
            </Trans>
          </p>
          <PrinterSays printer={printer} />
          <StrayHeatPanel printer={printer} />
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            <CheckItem
              text={reason === null ? t`Checked` : t`Needs a check: ${reason}`}
              done={!needsCheck}
              doneLabel={t`Checked`}
            >
              <Button
                variant="plain"
                isDisabled={!canOperate || pending}
                onPress={() => void check()}
              >
                {t`Checked`}
              </Button>
            </CheckItem>
            <CheckItem
              text={t`The last print is still on the bed until someone clears it.`}
              done={!notCleared}
              doneLabel={t`Cleared`}
            >
              {canOperate && !pending ? (
                <ClearButton printer={printer} variant="plain" onProblem={setProblem} />
              ) : (
                <Button variant="plain" isDisabled>
                  {t`Cleared`}
                </Button>
              )}
            </CheckItem>
          </ul>
          {!canOperate && (
            <p className="m-0 text-muted text-sm">
              <Trans>
                Both need permission to operate printers. The print goes on once both are done.
              </Trans>
            </p>
          )}
          {failed && (
            <Alert tone="error">
              <Trans>The manager could not record that. Try again.</Trans>
            </Alert>
          )}
          {problem !== null && <Alert tone="error">{problem}</Alert>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="quiet" onPress={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Button variant="brass" isDisabled={needsCheck || notCleared} onPress={onGoOn}>
              <Trans>Go on to print</Trans>
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

/** One line of the check window: what it says, then its action, or a tick once it is done. */
function CheckItem(props: {
  text: string;
  done: boolean;
  doneLabel: string;
  /** The control that does it, shown until it is done. */
  children: ReactNode;
}) {
  return (
    <li className="flex min-h-14 flex-wrap items-center justify-between gap-3 rounded-control border border-rule px-3 py-2">
      <span className="min-w-0 grow">{props.text}</span>
      {props.done ? (
        <span className="flex items-center gap-1.5 text-muted">
          <Checkmark size={16} aria-hidden="true" className="text-done" />
          {props.doneLabel}
        </span>
      ) : (
        props.children
      )}
    </li>
  );
}
