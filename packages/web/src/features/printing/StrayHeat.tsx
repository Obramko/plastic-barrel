import { TemperatureHot } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useId, useState } from 'react';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { useHeaterName } from '../printer/heaterName.ts';
import { useRefusalText } from './refusals.ts';
import { useHeatWithoutPrint } from './useOpenRuns.ts';

/** "Bed: 60 °C, Bed outer zone: 70 °C": the heaters that hold a target now. */
function useHeatersOn(): (printer: PrinterView) => string {
  const { t } = useLingui();
  const heaterName = useHeaterName();
  return (printer) =>
    printer.snapshot.heaters
      .filter((heater) => heater.target > 0)
      .map((heater) => {
        const name = heaterName(heater);
        const target = Math.round(heater.target);
        return t`${name}: ${target} °C`;
      })
      .join(', ');
}

/** What a `heating` refusal says: which heaters, when no job or run stands behind them. */
export function useHeatingText(printer: PrinterView): (stray: boolean) => string {
  const { t } = useLingui();
  const heatersOn = useHeatersOn();
  const refusalText = useRefusalText(printer.name);
  const prepared = useHeatWithoutPrint()(printer) === 'preparation';
  const { name } = printer;
  return (stray) => {
    const heaters = heatersOn(printer);
    if (prepared)
      return t`${name} heated up by itself for a file started on its screen: ${heaters}.`;
    return stray ? t`${name} has heaters on and no print: ${heaters}.` : refusalText('heating');
  };
}

/** Every heater of the printer off, after one question; for heat with nothing behind it. */
function TurnHeatersOff({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const heatersOn = useHeatersOn();
  const [asking, setAsking] = useState(false);
  if (me == null || !can(me, 'printers.operate')) return null;
  const { name } = printer;
  const heaters = heatersOn(printer);

  async function turnOff(): Promise<string | null> {
    const { response, error } = await api.POST('/api/printers/{id}/heaters-off', {
      params: { path: { id: printer.id } },
    });
    return response.ok ? null : (errorMessage(error) ?? t`The server did not answer.`);
  }

  return (
    <>
      <Button className="self-start" onPress={() => setAsking(true)}>
        <Trans>Turn the heaters off</Trans>
      </Button>
      <ConfirmDialog
        title={t`Turn off the heaters of ${name}?`}
        isOpen={asking}
        onClose={() => setAsking(false)}
        confirmLabel={t`Turn off`}
        tone="brass"
        onConfirm={turnOff}
      >
        <Trans>Now on: {heaters}. Every heater of the printer goes off, whoever set it.</Trans>
      </ConfirmDialog>
    </>
  );
}

/**
 * The way out of heat with no print before a start, there for as long as the heat is. Heat the
 * printer prepared a print with by itself says so.
 */
export function StrayHeatPanel({ printer }: { printer: PrinterView }) {
  const heat = useHeatWithoutPrint()(printer);
  const heatersOn = useHeatersOn();
  const titleId = useId();
  // A filament change has a line of its own, with the way to stop it.
  if (heat === null || heat === 'filament_change') return null;
  const prepared = heat === 'preparation';
  const tone = prepared ? 'text-busy' : 'text-check';
  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-wrap items-center justify-between gap-4 border-rule border-y py-4"
    >
      <div className="flex min-w-0 items-start gap-3">
        <TemperatureHot size={20} aria-hidden="true" className={`mt-0.5 shrink-0 ${tone}`} />
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id={titleId} className={`m-0 font-semibold text-label ${tone}`}>
            {prepared ? <Trans>Prepared for a print</Trans> : <Trans>Heaters on, no print</Trans>}
          </h2>
          <p className="m-0 text-muted">{heatersOn(printer)}</p>
          {prepared && (
            <p className="m-0 text-muted">
              <Trans>The printer heated up by itself for a file started on its screen.</Trans>
            </p>
          )}
        </div>
      </div>
      <TurnHeatersOff printer={printer} />
    </section>
  );
}

export interface HeatingRefusalProps {
  printer: PrinterView;
  /** Whether the server finds no job or run behind the heat. */
  stray: boolean;
  canOverride: boolean;
  ignoring: boolean;
  onIgnoring: (ignoring: boolean) => void;
}

/** A `heating` refusal in the start dialog and, for stray heat, the two ways past it (spec 5.6). */
export function HeatingRefusal(props: HeatingRefusalProps) {
  const { printer, stray, canOverride, ignoring, onIgnoring } = props;
  const printerName = printer.name;
  const heatingText = useHeatingText(printer);
  return (
    <div className="flex flex-col gap-2">
      <Alert tone={ignoring ? 'warning' : 'error'}>{heatingText(stray)}</Alert>
      {stray && <TurnHeatersOff printer={printer} />}
      {stray &&
        (canOverride ? (
          <Checkbox isSelected={ignoring} onChange={onIgnoring}>
            <span>
              <Trans>Ignore and start</Trans>{' '}
              <span className="text-muted">
                <Trans>
                  This print’s bed target, if it has one, replaces the one set. Recorded on the
                  print and in {printerName}’s log.
                </Trans>
              </span>
            </span>
          </Checkbox>
        ) : (
          <p className="m-0 text-muted text-sm">
            <Trans>Only an admin can start over them.</Trans>
          </p>
        ))}
    </div>
  );
}
