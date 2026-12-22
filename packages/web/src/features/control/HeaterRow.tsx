import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { HeaterGauge } from '../printer/HeaterGauge.tsx';
import { useHeaterName } from '../printer/heaterName.ts';
import type { BlockProps } from './blocks.tsx';

/** The tool a heater serves: `extruder` is 0, `extruder1` is 1; null for any other heater. */
function heaterTool(id: string): number | null {
  if (id === 'extruder') return 0;
  const match = /^extruder(\d+)$/.exec(id);
  return match === null ? null : Number(match[1]);
}

export function HeaterRow({
  printer,
  control,
  request,
  heater,
}: BlockProps & { heater: PrinterView['snapshot']['heaters'][number] }) {
  const { t, i18n } = useLingui();
  const name = useHeaterName()(heater);
  const [draft, setDraft] = useState<number | null>(null);
  const tool = heaterTool(heater.id);
  const quick =
    tool !== null
      ? (control.spoolTempsC[String(tool)] ?? null)
      : heater.kind === 'bed'
        ? control.spoolBedC
        : null;
  const value = draft ?? (heater.target > 0 ? heater.target : (quick ?? 0));
  const refused = control.actions.set_heater !== null;
  const key = `heater:${heater.id}`;
  const set = (targetC: number) =>
    void request
      .send(key, (client) =>
        client.PUT('/api/printers/{id}/heaters/{heater}', {
          params: { path: { id: printer.id, heater: heater.id } },
          body: { targetC },
        }),
      )
      .then((ok) => {
        if (ok) setDraft(null);
      });
  const quickText = quick === null ? null : i18n.number(quick, { maximumFractionDigits: 0 });
  return (
    <li className="flex flex-col gap-3">
      <HeaterGauge heater={heater} as="div" />
      <div className="flex flex-wrap items-end gap-2">
        <NumberField
          label={t`Target for ${name}, °C`}
          labelHidden
          minValue={0}
          maxValue={400}
          step={5}
          incrementLabel={t`Warmer`}
          decrementLabel={t`Cooler`}
          value={value}
          onChange={setDraft}
          isDisabled={refused}
        />
        <Button isDisabled={refused} isPending={request.pending === key} onPress={() => set(value)}>
          <Trans>Set</Trans>
        </Button>
        {quickText !== null && quick !== null && (
          <Button variant="quiet" isDisabled={refused} onPress={() => set(quick)}>
            <Trans>Spool {quickText} °C</Trans>
          </Button>
        )}
        <Button variant="quiet" isDisabled={refused} onPress={() => set(0)}>
          <Trans context="switch a heater or a fan off">Off</Trans>
        </Button>
      </div>
      {request.errors[key] !== undefined && <Alert tone="error">{request.errors[key]}</Alert>}
    </li>
  );
}
