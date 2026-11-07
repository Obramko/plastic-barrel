import { Checkmark } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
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
  const [pending, setPending] = useState(false);
  const printerName = printer.name;
  const needsCheck = printer.needsCheck !== null;
  const notCleared = printer.state === 'awaiting_clear';

  async function act(path: '/api/printers/needs-check/clear' | '/api/printers/plate-cleared') {
    setPending(true);
    setFailed(false);
    try {
      const { data } = await api.POST(path, { body: { ids: [printer.id] } });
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
              action={t`Checked`}
              enabled={canOperate && !pending}
              onPress={() => void act('/api/printers/needs-check/clear')}
            />
            <CheckItem
              text={t`The last print is still on the bed until someone clears it.`}
              done={!notCleared}
              action={t`Cleared`}
              enabled={canOperate && !pending}
              onPress={() => void act('/api/printers/plate-cleared')}
            />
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

function CheckItem(props: {
  text: string;
  done: boolean;
  action: string;
  enabled: boolean;
  onPress: () => void;
}) {
  return (
    <li className="flex min-h-14 flex-wrap items-center justify-between gap-3 rounded-control border border-rule px-3 py-2">
      <span className="min-w-0 grow">{props.text}</span>
      {props.done ? (
        <span className="flex items-center gap-1.5 text-muted">
          <Checkmark size={16} aria-hidden="true" className="text-done" />
          {props.action}
        </span>
      ) : (
        <Button variant="plain" isDisabled={!props.enabled} onPress={props.onPress}>
          {props.action}
        </Button>
      )}
    </li>
  );
}
