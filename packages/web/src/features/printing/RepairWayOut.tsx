import { Tools } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { mergePrinter } from '../../app/events.ts';
import { PRINTERS_KEY, VISIT_KEY } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { PRINT_START_KEY } from './queries.ts';
import { useRefusalText } from './refusals.ts';
import { useRepairLine } from './repairReasons.tsx';

/**
 * Takes a printer out of repair into Manual, as the mode switch on its page does (start in repair
 * spec 2). The check this latches is the next step: the print flow opens its check window.
 */
export function SwitchToManual({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const api = useApi();
  const client = useQueryClient();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function switchMode() {
    setPending(true);
    setProblem(null);
    try {
      const { data, error } = await api.PUT('/api/printers/{id}/mode', {
        params: { path: { id: printer.id } },
        body: { mode: 'manual' },
      });
      if (data === undefined) {
        setProblem(error?.error ?? t`The server did not change the mode.`);
        return;
      }
      client.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) => mergePrinter(list, data));
      void client.invalidateQueries({ queryKey: VISIT_KEY });
      void client.invalidateQueries({ queryKey: PRINT_START_KEY });
    } catch {
      setProblem(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <Button isPending={pending} onPress={() => void switchMode()}>
        {!pending && <Tools size={16} aria-hidden="true" />}
        <Trans>Switch to manual mode</Trans>
      </Button>
      {problem !== null && <Alert tone="error">{problem}</Alert>}
    </div>
  );
}

export interface RepairRefusalProps {
  printer: PrinterView;
  /** `printers.operate`: whoever may switch the mode may also print in repair. */
  canOperate: boolean;
  printing: boolean;
  onPrinting: (printing: boolean) => void;
}

/**
 * The `out_of_service` refusal of the start dialog and its two ways out (start in repair spec 2):
 * back to Manual, which a check follows, or one print with the printer left in repair.
 */
export function RepairRefusal({ printer, canOperate, printing, onPrinting }: RepairRefusalProps) {
  const printerName = printer.name;
  const refusalText = useRefusalText(printerName);
  const repairLine = useRepairLine()(printer, useNow());
  return (
    <div className="flex flex-col gap-2">
      <Alert tone={printing ? 'warning' : 'error'}>
        {refusalText('out_of_service')}
        {repairLine !== null && (
          <>
            <br />
            <span className="font-medium">{repairLine}</span>
          </>
        )}
      </Alert>
      {canOperate ? (
        <>
          <SwitchToManual printer={printer} />
          <Checkbox isSelected={printing} onChange={onPrinting}>
            <span>
              <Trans>Print in repair</Trans>{' '}
              <span className="text-muted">
                <Trans>
                  {printerName} stays in repair and starts nothing by itself. Recorded on the print
                  and in {printerName}’s log.
                </Trans>
              </span>
            </span>
          </Checkbox>
        </>
      ) : (
        <p className="m-0 text-muted text-sm">
          <Trans>
            Someone who may operate printers can switch {printerName} to manual mode or print in
            repair.
          </Trans>
        </p>
      )}
    </div>
  );
}
