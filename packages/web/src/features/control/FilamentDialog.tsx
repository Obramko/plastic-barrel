import { CheckmarkOutline } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useClock } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { controlQuery, useControlRequest } from './queries.ts';
import { usePrinterRefusalText, useRefusalText } from './refusals.ts';

export type FilamentAction = 'load_filament' | 'unload_filament';

/** The heater of a tool: `extruder` for the first, `extruder1` for the second. */
export function toolHeater(tool: number): string {
  return tool === 0 ? 'extruder' : `extruder${tool}`;
}

export interface FilamentDialogProps {
  printer: PrinterView;
  /** The action the dialog runs; null keeps it closed. */
  action: FilamentAction | null;
  onClose: () => void;
}

/**
 * Loads or unloads filament (printer control spec 6.3, 12.7): the nozzle temperature from the last
 * print, which can be changed, then the heating with its progress, then a reminder that the nozzle
 * stays hot. The printer's own macro does the work; the farm only heats first when it takes no
 * temperature.
 */
export function FilamentDialog({ printer, action, onClose }: FilamentDialogProps) {
  const { t } = useLingui();
  const name = printer.name;
  return (
    <Modal
      title={
        action === 'unload_filament'
          ? t`Unload filament from ${name}`
          : t`Load filament into ${name}`
      }
      isOpen={action !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {action !== null && <FilamentFlow printer={printer} action={action} onClose={onClose} />}
    </Modal>
  );
}

function FilamentFlow({
  printer,
  action,
  onClose,
}: {
  printer: PrinterView;
  action: FilamentAction;
  onClose: () => void;
}) {
  const { t, i18n } = useLingui();
  const api = useApi();
  const { time } = useDates();
  const clock = useClock();
  const control = useQuery(controlQuery(api, printer.id));
  const { send, pending, errors } = useControlRequest(printer.id);
  const tools = Math.max(control.data?.tools ?? 1, 1);
  const [tool, setTool] = useState(printer.snapshot.activeTool ?? 0);
  const [tempC, setTempC] = useState<number | null>(null);
  const [done, setDone] = useState<Date | null>(null);
  const spoolC = control.data?.spoolTempsC[String(tool)] ?? null;
  // The field takes the last print's temperature once it is known, unless the person typed one.
  useEffect(() => {
    if (tempC === null && spoolC !== null) setTempC(spoolC);
  }, [spoolC, tempC]);

  const binding = control.data?.bindings[action] ?? null;
  const refusal = control.data?.actions[action] ?? null;
  const actionRefusal = useRefusalText();
  const printerRefusal = usePrinterRefusalText();
  const refusalText = actionRefusal(action, refusal) ?? printerRefusal(refusal);
  const heater = printer.snapshot.heaters.find((item) => item.id === toolHeater(tool));
  const running = pending === action;
  const target = tempC ?? 0;
  const degrees = (value: number) => i18n.number(value, { maximumFractionDigits: 0 });

  if (done !== null) {
    const at = time(done);
    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <StatusMark
            icon={CheckmarkOutline}
            tone="text-done"
            label={action === 'load_filament' ? t`Loaded at ${at}` : t`Unloaded at ${at}`}
            truncate={false}
          />
          <span className="text-muted">
            <Trans>
              The nozzle stays at {degrees(target)} °C. Switch it off under Heat when you are done.
            </Trans>
          </span>
        </div>
        <div className="flex justify-end">
          <Button variant="brass" onPress={onClose}>
            <Trans context="finish the steps">Done</Trans>
          </Button>
        </div>
      </div>
    );
  }

  if (running) {
    const now = heater?.temperature ?? 0;
    return (
      <div className="flex flex-col gap-3">
        <span className="font-medium">
          <Trans>
            Heating the nozzle: {degrees(now)} of {degrees(target)} °C
          </Trans>
        </span>
        <ProgressBar value={target > 0 ? Math.min(now / target, 1) : 0} label={t`Heating`} />
        <span className="text-muted">
          {action === 'load_filament' ? (
            <Trans>Then {binding?.command ?? ''} runs. Feed the filament in.</Trans>
          ) : (
            <Trans>Then {binding?.command ?? ''} runs and the filament comes out.</Trans>
          )}
        </span>
        <span className="text-meta text-muted">
          <Trans>You may close this; the printer carries on.</Trans>
        </span>
      </div>
    );
  }

  const command = binding?.command ?? '';
  const temp = degrees(target);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (tempC === null) return;
        void send(action, (client) =>
          client.POST('/api/printers/{id}/maintenance/{action}', {
            params: { path: { id: printer.id, action } },
            body: { tempC, ...(tools > 1 ? { tool } : {}) },
          }),
        ).then((ok) => {
          if (ok) setDone(clock.now());
        });
      }}
    >
      {tools > 1 && (
        <SegmentedControl
          label={t`Tool`}
          value={String(tool)}
          onChange={(value) => setTool(Number(value))}
          options={Array.from({ length: tools }, (_, index) => ({
            id: String(index),
            label: String(index + 1),
          }))}
        />
      )}
      <NumberField
        label={t`Nozzle temperature, °C`}
        labelSize="small"
        minValue={150}
        maxValue={350}
        step={5}
        incrementLabel={t`Warmer`}
        decrementLabel={t`Cooler`}
        value={tempC}
        onChange={setTempC}
        placeholder={t`Type it`}
        {...(spoolC === null
          ? {}
          : { description: t`From the last print on this tool: ${degrees(spoolC)} °C` })}
      />
      {binding === null ? (
        <Alert tone="error">
          <Trans>
            Nothing is set to run for this. Set a macro in the printer's maintenance settings.
          </Trans>
        </Alert>
      ) : (
        <p className="m-0 max-w-prose text-muted">
          {binding.tempParam !== null ? (
            <Trans>
              The printer runs {command} at {temp} °C; the macro heats the nozzle itself.
            </Trans>
          ) : action === 'load_filament' ? (
            <Trans>
              The nozzle heats to {temp} °C, then the printer runs {command}. Feed the filament in
              once it is hot.
            </Trans>
          ) : (
            <Trans>
              The nozzle heats to {temp} °C, then the printer runs {command}.
            </Trans>
          )}
        </p>
      )}
      {refusalText !== null && <Alert tone="info">{refusalText}</Alert>}
      {errors[action] !== undefined && <Alert tone="error">{errors[action]}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="quiet" onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          type="submit"
          variant="brass"
          isDisabled={binding === null || tempC === null || refusal !== null}
        >
          {action === 'load_filament' ? <Trans>Load</Trans> : <Trans>Unload</Trans>}
        </Button>
      </div>
    </form>
  );
}
